/*
 * Copyright (c) 2026, Oracle and/or its affiliates.
 *
 * This program is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License, version 2.0,
 * as published by the Free Software Foundation.
 *
 * This program is designed to work with certain software (including
 * but not limited to OpenSSL) that is licensed under separate terms, as
 * designated in a particular file or component or in included license
 * documentation.  The authors of MySQL hereby grant you an additional
 * permission to link the program and your derivative works with the
 * separately licensed software that they have either included with
 * the program or referenced in the documentation.
 *
 * This program is distributed in the hope that it will be useful,  but
 * WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See
 * the GNU General Public License, version 2.0, for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program; if not, write to the Free Software Foundation, Inc.,
 * 51 Franklin St, Fifth Floor, Boston, MA 02110-1301 USA
 */

import "./TableEditorDialog.css";

import { Component, ComponentChild, createRef } from "preact";

import { MessageType } from "../../../app-logic/general-types.js";
import { Button } from "../../../components/ui/Button/Button.js";
import { Checkbox, CheckState } from "../../../components/ui/Checkbox/Checkbox.js";
import { Dialog } from "../../../components/ui/Dialog/Dialog.js";
import { Dropdown } from "../../../components/ui/Dropdown/Dropdown.js";
import { DropdownItem } from "../../../components/ui/Dropdown/DropdownItem.js";
import { Input } from "../../../components/ui/Input/Input.js";
import { Label } from "../../../components/ui/Label/Label.js";
import type { ShellInterfaceSqlEditor } from "../../../supplement/ShellInterface/ShellInterfaceSqlEditor.js";
import { requisitions } from "../../../supplement/Requisitions.js";
import { convertErrorToString } from "../../../utilities/helpers.js";
import {
    alterTableToSql, createColumn, createTableObjectId, createTableToSql, parseCreateTable, quoteName, removeColumn,
    togglePrimaryKey, validateTable, type ISqlGenerationOptions, type ITableColumn, type ITableDefinition,
    type ITableIndex, type ITableIndexPart, type TableIndexKind,
} from "./TableDefinition.js";

type TableEditorPage = "columns" | "indexes" | "review";

interface ITableEditorDialogState {
    page: TableEditorPage;
    loading: boolean;
    applying: boolean;
    table: ITableDefinition;
    selectedColumn?: number;
    selectedIndex?: number;
    messages: string[];
    sql: string;
}

/** Seconds to wait for other sessions that use the table. The server default is one day or even a year. */
const lockWaitTimeout = 10;

const columnTypes = [
    "INT", "INT UNSIGNED", "BIGINT", "BIGINT UNSIGNED", "SMALLINT", "TINYINT", "TINYINT(1)", "DECIMAL(10,2)", "FLOAT",
    "DOUBLE", "BIT(1)", "VARCHAR(45)", "VARCHAR(255)", "CHAR(10)", "TEXT", "MEDIUMTEXT", "LONGTEXT", "DATE", "DATETIME",
    "TIMESTAMP", "TIME", "YEAR", "JSON", "ENUM('a','b')", "SET('a','b')", "BINARY(16)", "VARBINARY(255)", "BLOB",
    "MEDIUMBLOB", "LONGBLOB", "POINT", "GEOMETRY",
];

const indexKinds: TableIndexKind[] = ["INDEX", "UNIQUE", "FULLTEXT", "SPATIAL"];

const emptyTable: ITableDefinition = { name: "", comment: "", columns: [], indexes: [] };

/**
 * Creates a copy of a list with some elements replaced.
 *
 * @param list The list to copy.
 * @param start The position of the first element to remove.
 * @param deleteCount The number of elements to remove.
 * @param items The elements to insert at that position.
 *
 * @returns The new list.
 */
const spliced = <T,>(list: T[], start: number, deleteCount: number, ...items: T[]): T[] => {
    const result = [...list];
    result.splice(start, deleteCount, ...items);

    return result;
};

/** A dialog to create new tables and to change the columns and indexes of existing tables. */
export class TableEditorDialog extends Component<{}, ITableEditorDialogState> {
    private dialogRef = createRef<Dialog>();
    private contentRef = createRef<HTMLDivElement>();

    private backend?: ShellInterfaceSqlEditor;
    private schema = "";
    private original?: ITableDefinition;
    private originalSql = "";
    private options: ISqlGenerationOptions = {};
    private resolve?: (name?: string) => void;
    private appliedName?: string;

    // Incremented with each use of the dialog to ignore results for an already closed one.
    private session = 0;

    public constructor(props: {}) {
        super(props);

        this.state = {
            page: "columns",
            loading: false,
            applying: false,
            table: emptyTable,
            messages: [],
            sql: "",
        };
    }

    /**
     * Opens the dialog to create a new or to change an existing table.
     *
     * @param backend The connection to use.
     * @param schema The schema of the table.
     * @param tableName The name of the table to change. Leave empty to create a new one.
     *
     * @returns The name of the created or changed table or undefined if nothing was changed.
     */
    public async show(backend: ShellInterfaceSqlEditor, schema: string,
        tableName?: string): Promise<string | undefined> {
        this.resolve?.();

        const session = ++this.session;
        this.backend = backend;
        this.schema = schema;
        this.original = undefined;
        this.originalSql = "";
        this.options = {};
        this.appliedName = undefined;

        this.setState({
            page: "columns",
            loading: true,
            applying: false,
            table: { ...emptyTable, name: tableName ?? "" },
            selectedColumn: undefined,
            selectedIndex: undefined,
            messages: [],
            sql: "",
        });

        this.dialogRef.current?.open({ closeOnEscape: false });

        const result = new Promise<string | undefined>((resolve) => {
            this.resolve = resolve;
        });

        try {
            await this.loadServerDetails();

            let table: ITableDefinition;
            if (tableName) {
                const sql = await this.loadCreateStatement(tableName);
                table = parseCreateTable(sql, this.options);
                if (session === this.session) {
                    this.original = table;
                    this.originalSql = sql;
                }
            } else {
                const column = createColumn({ name: "id", type: "INT", notNull: true, autoIncrement: true });
                table = togglePrimaryKey({ ...emptyTable, columns: [column] }, column.id);
            }

            if (session === this.session) {
                this.setState({
                    loading: false,
                    table,
                    selectedColumn: table.columns.at(0)?.id,
                    selectedIndex: table.indexes.at(0)?.id,
                });
            }
        } catch (reason) {
            if (session === this.session) {
                this.setState({ messages: [`Cannot load the table: ${convertErrorToString(reason)}`] });
            }
        }

        return result;
    }

    public render(): ComponentChild {
        const { page, loading, applying, table, messages } = this.state;

        const isReview = page === "review";
        const title = this.original || loading
            ? `Alter Table ${this.schema}.${this.original?.name ?? table.name}`
            : `Create Table in ${this.schema}`;

        const beginActions = isReview
            ? [
                <Button
                    key="back"
                    id="tableEditorBack"
                    caption="Back"
                    disabled={applying}
                    onClick={this.handleBack}
                />,
                <Button
                    key="copy"
                    id="tableEditorCopy"
                    caption="Copy SQL"
                    onClick={() => {
                        requisitions.writeToClipboard(`${this.state.sql};`);
                    }}
                />,
            ]
            : [];

        const endActions = [
            isReview
                ? <Button
                    key="apply"
                    id="tableEditorApply"
                    caption={applying ? "Applying…" : "Apply"}
                    isDefault
                    disabled={applying}
                    onClick={() => {
                        void this.apply();
                    }}
                />
                : <Button
                    key="review"
                    id="tableEditorReview"
                    caption="Review SQL…"
                    isDefault
                    disabled={loading}
                    onClick={this.handleReview}
                />,
            <Button
                key="cancel"
                id="tableEditorCancel"
                caption="Cancel"
                isDefault={false}
                disabled={applying}
                onClick={this.handleCancel}
            />,
        ];

        const content = (
            <div className="tableEditor" ref={this.contentRef}>
                {isReview ? this.renderReview() : this.renderEditor()}
                {messages.length > 0 &&
                    <div className="messages">
                        {messages.map((message) => {
                            return <Label key={message} type={MessageType.Error}>{message}</Label>;
                        })}
                    </div>
                }
            </div>
        );

        return (
            <Dialog
                ref={this.dialogRef}
                id="tableEditorDialog"
                caption={<Label>{title}</Label>}
                disabled={applying}
                content={content}
                actions={{ begin: beginActions, end: endActions }}
                onClose={this.handleClose}
            />
        );
    }

    private renderEditor(): ComponentChild {
        const { page, loading, table } = this.state;

        const tab = (id: TableEditorPage, caption: string): ComponentChild => {
            return (
                <button
                    type="button"
                    role="tab"
                    id={`tableEditorTab-${id}`}
                    aria-selected={page === id}
                    className={page === id ? "selected" : ""}
                    onClick={() => {
                        this.setState({ page: id, messages: [] });
                    }}
                >
                    {caption}
                </button>
            );
        };

        return (
            <>
                <div className="header">
                    <label>Table Name</label>
                    <Input
                        id="tableEditorName"
                        value={table.name}
                        disabled={loading}
                        autoFocus={!this.original}
                        spellCheck={false}
                        onChange={(_e, props) => {
                            this.updateTable({ name: props.value });
                        }}
                    />
                    <label>Comment</label>
                    <Input
                        id="tableEditorComment"
                        value={table.comment}
                        disabled={loading}
                        onChange={(_e, props) => {
                            this.updateTable({ comment: props.value });
                        }}
                    />
                </div>
                <div className="tabs" role="tablist">
                    {tab("columns", "Columns")}
                    {tab("indexes", "Indexes")}
                </div>
                {!loading && (page === "columns" ? this.renderColumns() : this.renderIndexes())}
            </>
        );
    }

    private renderColumns(): ComponentChild {
        const { table, selectedColumn } = this.state;

        const primaryKey = table.indexes.find((index) => {
            return index.kind === "PRIMARY";
        });

        const selectedPosition = table.columns.findIndex((column) => {
            return column.id === selectedColumn;
        });
        const hasSelection = selectedPosition >= 0;

        return (
            <>
                <div className="scrollArea">
                    <table className="columnList">
                        <thead>
                            <tr>
                                <th>Column Name</th>
                                <th>Data Type</th>
                                <th data-tooltip="Primary Key">PK</th>
                                <th data-tooltip="Not Null">NN</th>
                                <th data-tooltip="Auto Increment">AI</th>
                                <th data-tooltip="Default value as SQL expression. Text is quoted automatically.">
                                    Default
                                </th>
                                <th>Comment</th>
                            </tr>
                        </thead>
                        <tbody>
                            {table.columns.map((column) => {
                                const isKey = primaryKey?.parts.some((part) => {
                                    return part.columnId === column.id;
                                }) ?? false;

                                return this.renderColumn(column, isKey);
                            })}
                        </tbody>
                    </table>
                    <datalist id="tableEditorTypes">
                        {columnTypes.map((type) => {
                            return <option key={type} value={type} />;
                        })}
                    </datalist>
                </div>
                <div className="buttons">
                    <Button id="tableEditorAddColumn" caption="Add Column" onClick={this.addColumn} />
                    <Button
                        id="tableEditorRemoveColumn"
                        caption="Remove Column"
                        disabled={!hasSelection}
                        onClick={this.removeSelectedColumn}
                    />
                    <Button
                        id="tableEditorColumnUp"
                        caption="Move Up"
                        disabled={selectedPosition < 1}
                        onClick={() => {
                            this.moveSelectedColumn(-1);
                        }}
                    />
                    <Button
                        id="tableEditorColumnDown"
                        caption="Move Down"
                        disabled={!hasSelection || selectedPosition === table.columns.length - 1}
                        onClick={() => {
                            this.moveSelectedColumn(1);
                        }}
                    />
                </div>
                {hasSelection && this.renderColumnDetails(table.columns[selectedPosition])}
            </>
        );
    }

    private renderColumn(column: ITableColumn, isKey: boolean): ComponentChild {
        const { selectedColumn } = this.state;

        const isGenerated = column.expression.trim().length > 0;
        const textCell = (key: "name" | "type" | "defaultValue" | "comment", disabled = false): ComponentChild => {
            return (
                <td className={key}>
                    <Input
                        value={column[key]}
                        disabled={disabled}
                        spellCheck={false}
                        list={key === "type" ? "tableEditorTypes" : undefined}
                        aria-label={key}
                        onChange={(_e, props) => {
                            this.updateColumn(column.id, { [key]: props.value });
                        }}
                    />
                </td>
            );
        };

        const checkCell = (key: string, checked: boolean, disabled: boolean, onChange: () => void): ComponentChild => {
            return (
                <td className={`check ${key}`}>
                    <Checkbox
                        checkState={checked ? CheckState.Checked : CheckState.Unchecked}
                        disabled={disabled}
                        aria-label={key}
                        onChange={onChange}
                    />
                </td>
            );
        };

        return (
            <tr
                key={column.id}
                data-column={column.id}
                className={column.id === selectedColumn ? "selected" : ""}
                onFocusCapture={() => {
                    this.setState({ selectedColumn: column.id });
                }}
                onClick={() => {
                    this.setState({ selectedColumn: column.id });
                }}
            >
                {textCell("name")}
                {textCell("type")}
                {checkCell("primaryKey", isKey, false, () => {
                    this.setState(({ table }) => {
                        return { table: togglePrimaryKey(table, column.id), messages: [] };
                    });
                })}
                {checkCell("notNull", column.notNull, isKey, () => {
                    this.updateColumn(column.id, {
                        notNull: !column.notNull,
                        defaultValue: !column.notNull && column.defaultValue.trim().toUpperCase() === "NULL"
                            ? ""
                            : column.defaultValue,
                    });
                })}
                {checkCell("autoIncrement", column.autoIncrement, isGenerated, () => {
                    this.toggleAutoIncrement(column);
                })}
                {textCell("defaultValue", isGenerated || column.autoIncrement)}
                {textCell("comment")}
            </tr>
        );
    }

    private renderColumnDetails(column: ITableColumn): ComponentChild {
        const field = (key: "charset" | "collation" | "onUpdate" | "expression" | "extra", caption: string,
            placeholder?: string): ComponentChild => {
            return (
                <>
                    <label>{caption}</label>
                    <Input
                        id={`tableEditorColumn-${key}`}
                        value={column[key]}
                        placeholder={placeholder}
                        spellCheck={false}
                        onChange={(_e, props) => {
                            const changes: Partial<ITableColumn> = { [key]: props.value };

                            // A collation belongs to exactly one character set.
                            if (key === "collation" && !props.value.startsWith(column.charset)) {
                                changes.charset = "";
                            }
                            this.updateColumn(column.id, changes);
                        }}
                    />
                </>
            );
        };

        return (
            <div className="details" key={column.id}>
                {field("charset", "Character Set", "<table default>")}
                {field("collation", "Collation", "<table default>")}
                {field("onUpdate", "On Update", "e.g. CURRENT_TIMESTAMP")}
                {field("extra", "Other Attributes")}
                {field("expression", "Generated As", "<expression for a generated column>")}
                <Checkbox
                    id="tableEditorColumn-stored"
                    caption="Stored"
                    disabled={!column.expression.trim()}
                    checkState={column.stored ? CheckState.Checked : CheckState.Unchecked}
                    onChange={() => {
                        this.updateColumn(column.id, { stored: !column.stored });
                    }}
                />
            </div>
        );
    }

    private renderIndexes(): ComponentChild {
        const { table, selectedIndex } = this.state;

        const index = table.indexes.find((candidate) => {
            return candidate.id === selectedIndex;
        });

        return (
            <>
                <div className="indexArea">
                    <div className="scrollArea">
                        <table className="indexList">
                            <thead>
                                <tr>
                                    <th>Index Name</th>
                                    <th>Type</th>
                                </tr>
                            </thead>
                            <tbody>
                                {table.indexes.map((entry) => {
                                    return this.renderIndex(entry);
                                })}
                            </tbody>
                        </table>
                    </div>
                    <div className="scrollArea">
                        {index && this.renderIndexParts(index)}
                    </div>
                </div>
                <div className="buttons">
                    <Button id="tableEditorAddIndex" caption="Add Index" onClick={this.addIndex} />
                    <Button
                        id="tableEditorRemoveIndex"
                        caption="Remove Index"
                        disabled={!index}
                        onClick={this.removeSelectedIndex}
                    />
                </div>
                {index &&
                    <div className="details" key={index.id}>
                        <label>Options</label>
                        <Input
                            id="tableEditorIndex-options"
                            value={index.options}
                            placeholder="e.g. COMMENT 'text'"
                            spellCheck={false}
                            onChange={(_e, props) => {
                                this.updateIndex(index.id, { options: props.value });
                            }}
                        />
                    </div>
                }
            </>
        );
    }

    private renderIndex(index: ITableIndex): ComponentChild {
        const { selectedIndex } = this.state;

        const isPrimary = index.kind === "PRIMARY";
        const kinds = indexKinds.includes(index.kind) ? indexKinds : [index.kind, ...indexKinds];

        return (
            <tr
                key={index.id}
                data-index={index.id}
                className={index.id === selectedIndex ? "selected" : ""}
                onFocusCapture={() => {
                    this.setState({ selectedIndex: index.id });
                }}
                onClick={() => {
                    this.setState({ selectedIndex: index.id });
                }}
            >
                <td className="name">
                    <Input
                        value={index.name}
                        disabled={isPrimary}
                        spellCheck={false}
                        aria-label="index name"
                        onChange={(_e, props) => {
                            this.updateIndex(index.id, { name: props.value });
                        }}
                    />
                </td>
                <td className="type">
                    <Dropdown
                        id={`tableEditorIndexKind-${index.id}`}
                        selection={index.kind}
                        disabled={isPrimary}
                        onSelect={(_accept, selection) => {
                            const kind = [...selection][0] as TableIndexKind | undefined;
                            if (kind) {
                                this.updateIndex(index.id, { kind });
                            }
                        }}
                    >
                        {kinds.map((kind) => {
                            return <DropdownItem key={kind} id={kind} caption={kind} />;
                        })}
                    </Dropdown>
                </td>
            </tr>
        );
    }

    private renderIndexParts(index: ITableIndex): ComponentChild {
        const { table } = this.state;

        const unusedColumns = table.columns.filter((column) => {
            return !index.parts.some((part) => {
                return part.columnId === column.id;
            });
        });

        const updatePart = (position: number, changes: Partial<ITableIndexPart>): void => {
            this.updateIndex(index.id, {
                parts: index.parts.map((part, i) => {
                    return i === position ? { ...part, ...changes } : part;
                }),
            });
        };

        return (
            <table className="partList">
                <thead>
                    <tr>
                        <th />
                        <th>Column</th>
                        <th data-tooltip="Position in the index">#</th>
                        <th data-tooltip="Number of characters to index">Length</th>
                        <th data-tooltip="Descending order">DESC</th>
                        <th />
                    </tr>
                </thead>
                <tbody>
                    {index.parts.map((part, position) => {
                        const column = table.columns.find((candidate) => {
                            return candidate.id === part.columnId;
                        });

                        return (
                            <tr key={part.columnId ?? part.expression} data-part={column?.name}>
                                <td className="check">
                                    <Checkbox
                                        checkState={CheckState.Checked}
                                        aria-label="use column"
                                        onChange={() => {
                                            this.updateIndex(index.id, { parts: spliced(index.parts, position, 1) });
                                        }}
                                    />
                                </td>
                                <td>{column?.name ?? part.expression}</td>
                                <td className="position">{position + 1}</td>
                                <td className="length">
                                    <Input
                                        value={part.length}
                                        disabled={!column}
                                        aria-label="length"
                                        onChange={(_e, props) => {
                                            updatePart(position, { length: props.value.replace(/\D/g, "") });
                                        }}
                                    />
                                </td>
                                <td className="check">
                                    <Checkbox
                                        checkState={part.descending ? CheckState.Checked : CheckState.Unchecked}
                                        aria-label="descending"
                                        onChange={() => {
                                            updatePart(position, { descending: !part.descending });
                                        }}
                                    />
                                </td>
                                <td>
                                    <Button
                                        imageOnly
                                        disabled={position === 0}
                                        data-tooltip="Move up"
                                        onClick={() => {
                                            const parts = spliced(index.parts, position, 1);
                                            parts.splice(position - 1, 0, part);
                                            this.updateIndex(index.id, { parts });
                                        }}
                                    >
                                        ↑
                                    </Button>
                                </td>
                            </tr>
                        );
                    })}
                    {unusedColumns.map((column) => {
                        return (
                            <tr key={column.id} data-part={column.name}>
                                <td className="check">
                                    <Checkbox
                                        checkState={CheckState.Unchecked}
                                        aria-label="use column"
                                        onChange={() => {
                                            if (index.kind === "PRIMARY") {
                                                this.setState({ table: togglePrimaryKey(table, column.id) });
                                            } else {
                                                const part = {
                                                    columnId: column.id, length: "", descending: false, extra: "",
                                                };
                                                this.updateIndex(index.id, { parts: [...index.parts, part] });
                                            }
                                        }}
                                    />
                                </td>
                                <td colSpan={5}>{column.name}</td>
                            </tr>
                        );
                    })}
                </tbody>
            </table>
        );
    }

    private renderReview(): ComponentChild {
        const { table, sql } = this.state;

        const warnings: string[] = [];
        this.original?.columns.forEach((column) => {
            const current = table.columns.find((candidate) => {
                return candidate.id === column.id;
            });
            if (!current) {
                warnings.push(`Dropping the column "${column.name}" deletes all its data.`);
            } else if (current.type.trim() !== column.type) {
                warnings.push(`Changing the data type of "${column.name}" from ${column.type} to `
                    + `${current.type.trim()} converts its data, which can fail or lose information.`);
            }
        });

        return (
            <>
                <Label>These changes will be executed on the server. They cannot be undone with a rollback.</Label>
                {warnings.map((warning) => {
                    return <Label key={warning} className="warning" type={MessageType.Warning}>{warning}</Label>;
                })}
                <div className="scrollArea sql">
                    <Label id="tableEditorSql" language="mysql">{`${sql};`}</Label>
                </div>
            </>
        );
    }

    private updateTable(changes: Partial<ITableDefinition>): void {
        this.setState(({ table }) => {
            return { table: { ...table, ...changes }, messages: [] };
        });
    }

    private updateColumn(id: number, changes: Partial<ITableColumn>): void {
        this.setState(({ table }) => {
            return {
                table: {
                    ...table,
                    columns: table.columns.map((column) => {
                        return column.id === id ? { ...column, ...changes } : column;
                    }),
                },
                messages: [],
            };
        });
    }

    private updateIndex(id: number, changes: Partial<ITableIndex>): void {
        this.setState(({ table }) => {
            return {
                table: {
                    ...table,
                    indexes: table.indexes.map((index) => {
                        return index.id === id ? { ...index, ...changes } : index;
                    }),
                },
                messages: [],
            };
        });
    }

    private toggleAutoIncrement(column: ITableColumn): void {
        this.setState(({ table }) => {
            const autoIncrement = !column.autoIncrement;
            let result: ITableDefinition = {
                ...table,
                columns: table.columns.map((candidate) => {
                    if (candidate.id === column.id) {
                        return autoIncrement
                            ? { ...candidate, autoIncrement, notNull: true, defaultValue: "" }
                            : { ...candidate, autoIncrement };
                    }

                    // Only one column can be used for auto increment.
                    return autoIncrement ? { ...candidate, autoIncrement: false } : candidate;
                }),
            };

            const hasPrimaryKey = table.indexes.some((index) => {
                return index.kind === "PRIMARY";
            });
            if (autoIncrement && !hasPrimaryKey) {
                result = togglePrimaryKey(result, column.id);
            }

            return { table: result, messages: [] };
        });
    }

    private focusInput(selector: string): void {
        this.contentRef.current?.querySelector<HTMLInputElement>(selector)?.focus();
    }

    private addColumn = (): void => {
        const column = createColumn({ type: "VARCHAR(45)", defaultValue: "NULL" });
        this.setState(({ table, selectedColumn }) => {
            const position = table.columns.findIndex((candidate) => {
                return candidate.id === selectedColumn;
            });

            return {
                table: {
                    ...table,
                    columns: spliced(table.columns, position < 0 ? table.columns.length : position + 1, 0, column),
                },
                selectedColumn: column.id,
                messages: [],
            };
        }, () => {
            this.focusInput(`[data-column="${column.id}"] .name input`);
        });
    };

    private removeSelectedColumn = (): void => {
        this.setState(({ table, selectedColumn }) => {
            const position = table.columns.findIndex((column) => {
                return column.id === selectedColumn;
            });
            if (position < 0) {
                return null;
            }

            const result = removeColumn(table, selectedColumn!);

            return {
                table: result,
                selectedColumn: result.columns.at(Math.min(position, result.columns.length - 1))?.id,
                messages: [],
            };
        });
    };

    private moveSelectedColumn(offset: number): void {
        this.setState(({ table, selectedColumn }) => {
            const position = table.columns.findIndex((column) => {
                return column.id === selectedColumn;
            });
            const target = position + offset;
            if (position < 0 || target < 0 || target >= table.columns.length) {
                return null;
            }

            const columns = spliced(table.columns, position, 1);
            columns.splice(target, 0, table.columns[position]);

            return { table: { ...table, columns }, messages: [] };
        });
    }

    private addIndex = (): void => {
        const index: ITableIndex = { id: createTableObjectId(), name: "", kind: "INDEX", parts: [], options: "" };
        this.setState(({ table }) => {
            return {
                table: { ...table, indexes: [...table.indexes, index] },
                selectedIndex: index.id,
                messages: [],
            };
        }, () => {
            this.focusInput(`[data-index="${index.id}"] .name input`);
        });
    };

    private removeSelectedIndex = (): void => {
        this.setState(({ table, selectedIndex }) => {
            const indexes = table.indexes.filter((index) => {
                return index.id !== selectedIndex;
            });

            return { table: { ...table, indexes }, selectedIndex: indexes.at(0)?.id, messages: [] };
        });
    };

    private handleReview = (): void => {
        const { table } = this.state;

        const messages = validateTable(table);
        if (messages.length > 0) {
            this.setState({ messages });

            return;
        }

        const sql = this.original
            ? alterTableToSql(this.schema, this.original, table, this.options)
            : createTableToSql(this.schema, table, this.options);
        if (!sql) {
            this.setState({ messages: ["There are no changes to apply."] });

            return;
        }

        this.setState({ page: "review", sql, messages: [] });
    };

    private handleBack = (): void => {
        this.setState({ page: "columns", messages: [] });
    };

    private handleCancel = (): void => {
        this.dialogRef.current?.close(true);
    };

    private handleClose = (): void => {
        ++this.session;
        this.resolve?.(this.appliedName);
        this.resolve = undefined;
    };

    /** Executes the statement. It runs in the service session to not commit open transactions of the user. */
    private async apply(): Promise<void> {
        const { table, sql, applying } = this.state;
        if (!this.backend || applying) {
            return;
        }

        this.setState({ applying: true, messages: [] });
        try {
            if (this.original) {
                const currentSql = await this.loadCreateStatement(this.original.name);
                const withoutCounter = (text: string): string => {
                    return text.replace(/ AUTO_INCREMENT=\d+/, "");
                };
                if (withoutCounter(currentSql) !== withoutCounter(this.originalSql)) {
                    throw new Error("The table was changed on the server in the meantime. Close this dialog and open "
                        + "it again to continue with the current definition.");
                }
            }

            await this.backend.executeService(`SET SESSION lock_wait_timeout = ${lockWaitTimeout}`);
            try {
                await this.backend.executeService(sql);
            } finally {
                await this.backend.executeService("SET SESSION lock_wait_timeout = DEFAULT");
            }

            this.appliedName = table.name.trim();
            this.setState({ applying: false }, () => {
                this.dialogRef.current?.close(false);
            });
        } catch (reason) {
            let message = convertErrorToString(reason);
            if (/lock wait timeout/i.test(message)) {
                message += " Another session uses the table. If you have pending changes in an SQL editor, commit or "
                    + "roll them back and try again.";
            }
            this.setState({ applying: false, messages: [message] });
        }
    }

    private async loadServerDetails(): Promise<void> {
        const result = await this.backend?.executeService("SELECT @@sql_mode, VERSION()");
        const [sqlMode, version] = (result?.rows?.[0] ?? ["", ""]) as string[];
        const [major, minor, patch] = version.split(/[.-]/).map(Number);
        const isMariaDB = /mariadb/i.test(version);
        const number = (major * 10000) + (minor * 100) + patch;

        this.options = {
            noBackslashEscapes: sqlMode.includes("NO_BACKSLASH_ESCAPES"),
            canRenameIndex: number >= (isMariaDB ? 100502 : 50700),
        };
    }

    private async loadCreateStatement(tableName: string): Promise<string> {
        const result = await this.backend?.executeService(
            `SHOW CREATE TABLE ${quoteName(this.schema)}.${quoteName(tableName)}`,
        );
        const row = result?.rows?.[0] as string[] | undefined;
        if (!row || row.length < 2) {
            throw new Error("The server did not return the table definition.");
        }

        return row[1];
    }
}
