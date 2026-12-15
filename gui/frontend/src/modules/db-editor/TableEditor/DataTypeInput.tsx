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

import { Component, ComponentChild, createRef } from "preact";

import { ComponentPlacement } from "../../../components/ui/Component/ComponentBase.js";
import { DropdownItem } from "../../../components/ui/Dropdown/DropdownItem.js";
import { Input } from "../../../components/ui/Input/Input.js";
import { Popup } from "../../../components/ui/Popup/Popup.js";
import { KeyboardKeys } from "../../../utilities/helpers.js";

const dataTypes = [
    "INT", "INT UNSIGNED", "BIGINT", "BIGINT UNSIGNED", "SMALLINT", "TINYINT", "TINYINT(1)", "DECIMAL(10,2)", "FLOAT",
    "DOUBLE", "BIT(1)", "VARCHAR(45)", "VARCHAR(255)", "CHAR(10)", "TEXT", "MEDIUMTEXT", "LONGTEXT", "DATE", "DATETIME",
    "TIMESTAMP", "TIME", "YEAR", "JSON", "ENUM('a','b')", "SET('a','b')", "BINARY(16)", "VARBINARY(255)", "BLOB",
    "MEDIUMBLOB", "LONGBLOB", "POINT", "GEOMETRY",
];

interface IDataTypeInputProperties {
    value: string;
    onChange: (value: string) => void;
}

interface IDataTypeInputState {
    /** The index of the highlighted type in the list. */
    current: number;
}

/** An input field for a data type with a list of common types. Any other text can be entered too. */
export class DataTypeInput extends Component<IDataTypeInputProperties, IDataTypeInputState> {
    private inputRef = createRef<HTMLInputElement>();
    private listRef = createRef<HTMLDivElement>();
    private popupRef = createRef<Popup>();

    public constructor(props: IDataTypeInputProperties) {
        super(props);

        this.state = { current: -1 };
    }

    public render(): ComponentChild {
        const { value, onChange } = this.props;
        const { current } = this.state;

        return (
            <div className="dataTypeInput">
                <Input
                    innerRef={this.inputRef}
                    value={value}
                    spellCheck={false}
                    aria-label="type"
                    onChange={(_e, props) => {
                        this.popupRef.current?.close(true);
                        onChange(props.value);
                    }}
                    onCustomKeyDown={this.handleKeyDown}
                />
                <span
                    className="arrow"
                    role="button"
                    aria-label="show data types"
                    onMouseDown={(e) => {
                        // Keep the focus in the input field.
                        e.preventDefault();
                    }}
                    onClick={() => {
                        this.inputRef.current?.focus();
                        this.open();
                    }}
                />
                <Popup
                    ref={this.popupRef}
                    className="dropdownList dataTypeList"
                    innerRef={this.listRef}
                    showArrow={false}
                    placement={ComponentPlacement.BottomLeft}
                    onOpen={this.scrollToCurrent}
                >
                    {dataTypes.map((type, index) => {
                        return (
                            <DropdownItem
                                key={type}
                                caption={type}
                                selected={index === current}
                                onMouseDown={(e) => {
                                    e.preventDefault();
                                }}
                                onClick={() => {
                                    this.accept(type);
                                }}
                            />
                        );
                    })}
                </Popup>
            </div>
        );
    }

    private open(): void {
        const { value } = this.props;

        // Highlight the same type or at least one that only differs in its parameters.
        const text = value.trim().toUpperCase();
        let current = dataTypes.indexOf(text);
        if (current < 0) {
            const name = /^\w*/.exec(text)![0];
            current = dataTypes.findIndex((type) => {
                return name !== "" && /^\w*/.exec(type)![0] === name;
            });
        }

        const input = this.inputRef.current;
        if (input) {
            this.setState({ current });
            this.popupRef.current?.open(input.getBoundingClientRect());
        }
    }

    private accept(type: string): void {
        const { onChange } = this.props;

        this.popupRef.current?.close(false);
        onChange(type);

        // Select the parameters, as they usually have to be adjusted.
        setTimeout(() => {
            const input = this.inputRef.current;
            const start = type.indexOf("(") + 1;
            input?.focus();
            if (start > 0) {
                input?.setSelectionRange(start, type.length - 1);
            }
        }, 0);
    }

    private scrollToCurrent = (): void => {
        this.listRef.current?.querySelector(".dropdownItem.selected")?.scrollIntoView({ block: "nearest" });
    };

    private handleKeyDown = (e: KeyboardEvent): boolean => {
        const { current } = this.state;

        const isOpen = this.popupRef.current?.isOpen ?? false;
        switch (e.key) {
            case KeyboardKeys.ArrowDown:
            case KeyboardKeys.ArrowUp: {
                if (isOpen) {
                    const offset = e.key === KeyboardKeys.ArrowDown ? 1 : -1;
                    const next = Math.min(Math.max(current + offset, 0), dataTypes.length - 1);
                    this.setState({ current: next }, this.scrollToCurrent);
                } else {
                    this.open();
                }
                break;
            }

            case KeyboardKeys.Enter: {
                if (!isOpen || current < 0) {
                    return false;
                }
                this.accept(dataTypes[current]);
                break;
            }

            case KeyboardKeys.Tab: {
                this.popupRef.current?.close(true);

                return false;
            }

            default: {
                return false;
            }
        }

        e.preventDefault();
        e.stopPropagation();

        return true;
    };
}
