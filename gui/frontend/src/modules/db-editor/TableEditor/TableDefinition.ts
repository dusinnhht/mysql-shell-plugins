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

/** One column of a table. All SQL parts are kept as they are written in the CREATE TABLE statement. */
export interface ITableColumn {
    /** Identifies the column independent of its name. */
    id: number;
    name: string;

    /** The full data type, including parameters and modifiers like UNSIGNED. */
    type: string;
    charset: string;
    collation: string;
    notNull: boolean;
    autoIncrement: boolean;

    /** The default value as SQL expression or an empty string if there is none. */
    defaultValue: string;

    /** The ON UPDATE expression or an empty string. */
    onUpdate: string;
    comment: string;

    /** The expression of a generated column, without the outer parentheses. Empty for normal columns. */
    expression: string;
    stored: boolean;

    /** All attributes which have no own field. They are written back unchanged. */
    extra: string;
}

export type TableIndexKind = "PRIMARY" | "UNIQUE" | "INDEX" | "FULLTEXT" | "SPATIAL" | "VECTOR";

export interface ITableIndexPart {
    /** The id of the indexed column, or undefined for a functional key part. */
    columnId?: number;

    /** The expression of a functional key part, including parentheses. */
    expression?: string;

    /** The number of characters to index or an empty string for the entire column. */
    length: string;
    descending: boolean;

    /** All attributes which have no own field. */
    extra: string;
}

export interface ITableIndex {
    id: number;
    name: string;
    kind: TableIndexKind;
    parts: ITableIndexPart[];

    /** Everything specified after the key parts. */
    options: string;
}

export interface ITableDefinition {
    name: string;
    comment: string;
    columns: ITableColumn[];
    indexes: ITableIndex[];
}

export interface ISqlGenerationOptions {
    /** True if the server does not treat the backslash as escape character (SQL mode NO_BACKSLASH_ESCAPES). */
    noBackslashEscapes?: boolean;

    /** True if the server supports ALTER TABLE ... RENAME INDEX. */
    canRenameIndex?: boolean;
}

interface ISqlToken {
    text: string;
    type: "identifier" | "string" | "word" | "group" | "comment" | "comma";

    /** The offset directly after the token. */
    end: number;

    /** True if there is no whitespace between this and the previous token. */
    adjacent: boolean;
}

const indexKinds = new Map<string, TableIndexKind>([
    ["PRIMARY", "PRIMARY"],
    ["UNIQUE", "UNIQUE"],
    ["KEY", "INDEX"],
    ["INDEX", "INDEX"],
    ["FULLTEXT", "FULLTEXT"],
    ["SPATIAL", "SPATIAL"],
    ["VECTOR", "VECTOR"],
]);

const otherTableElements = new Set(["CONSTRAINT", "FOREIGN", "CHECK", "PERIOD"]);
const textTypes = /^(?:(?:var)?char|character|n(?:ational )?(?:var)?char|(?:tiny|medium|long)?text|enum|set)\b/i;
const temporalTypes = /^(?:date|datetime|timestamp|time|year)\b/i;

let nextId = 1;

/** @returns A new id for a column or index. */
export const createTableObjectId = (): number => {
    return nextId++;
};

/**
 * Quotes an identifier for use in a statement.
 *
 * @param name The identifier.
 *
 * @returns The quoted identifier.
 */
export const quoteName = (name: string): string => {
    return "`" + name.replaceAll("`", "``") + "`";
};

/**
 * Creates a string literal. Unlike `quoteString` this is not meant for LIKE patterns, so percent signs stay as is.
 *
 * @param text The text to quote.
 * @param options Details about the server.
 *
 * @returns The string literal.
 */
export const quoteText = (text: string, options: ISqlGenerationOptions = {}): string => {
    let result = text.replaceAll("'", "''");
    if (!options.noBackslashEscapes) {
        result = result.replaceAll("\\", "\\\\").replaceAll("\n", "\\n").replaceAll("\r", "\\r")
            .replaceAll("\0", "\\0");
    }

    return `'${result}'`;
};

const unquote = (text: string, options: ISqlGenerationOptions): string => {
    const quote = text[0];
    if (quote !== "'" && quote !== "\"" && quote !== "`") {
        return text;
    }

    const content = text.substring(1, text.length - 1).replaceAll(quote + quote, quote);
    if (quote === "`" || options.noBackslashEscapes) {
        return content;
    }

    return content.replace(/\\(.)/gs, (_match, char: string) => {
        switch (char) {
            case "n": {
                return "\n";
            }

            case "r": {
                return "\r";
            }

            case "t": {
                return "\t";
            }

            case "b": {
                return "\b";
            }

            case "Z": {
                return "\x1a";
            }

            case "0": {
                return "\0";
            }

            default: {
                return char;
            }
        }
    });
};

/**
 * Finds the end of a quoted text.
 *
 * @param sql The SQL text.
 * @param start The offset of the opening quote.
 * @param options Details about the server.
 *
 * @returns The offset after the closing quote.
 */
const skipQuoted = (sql: string, start: number, options: ISqlGenerationOptions): number => {
    const quote = sql[start];
    let index = start + 1;
    while (index < sql.length) {
        if (sql[index] === "\\" && quote !== "`" && !options.noBackslashEscapes) {
            index += 2;
        } else if (sql[index] !== quote) {
            ++index;
        } else if (sql[index + 1] === quote) {
            index += 2;
        } else {
            return index + 1;
        }
    }

    throw new Error("The table definition contains an unterminated quoted text.");
};

const skipComment = (sql: string, start: number): number => {
    const end = sql.indexOf("*/", start + 2);

    return end < 0 ? sql.length : end + 2;
};

const skipGroup = (sql: string, start: number, options: ISqlGenerationOptions): number => {
    let depth = 0;
    let index = start;
    while (index < sql.length) {
        const char = sql[index];
        if (char === "'" || char === "\"" || char === "`") {
            index = skipQuoted(sql, index, options);
            continue;
        }

        if (char === "/" && sql[index + 1] === "*") {
            index = skipComment(sql, index);
            continue;
        }

        ++index;
        if (char === "(") {
            ++depth;
        } else if (char === ")" && --depth === 0) {
            return index;
        }
    }

    throw new Error("The table definition contains an unterminated parenthesis.");
};

/**
 * Splits a part of a CREATE TABLE statement into tokens. Text in parentheses is returned as a single token and
 * everything that directly follows a word without a whitespace (like parameters) belongs to that word.
 *
 * @param sql The text to split.
 * @param options Details about the server.
 *
 * @returns The list of tokens.
 */
const tokenize = (sql: string, options: ISqlGenerationOptions): ISqlToken[] => {
    const result: ISqlToken[] = [];
    let index = 0;
    let lastEnd = -1;

    const push = (type: ISqlToken["type"], end: number): void => {
        result.push({ text: sql.substring(index, end), type, end, adjacent: index === lastEnd });
        index = end;
        lastEnd = end;
    };

    while (index < sql.length) {
        const char = sql[index];
        if (/\s/.test(char)) {
            ++index;
        } else if (char === ",") {
            push("comma", index + 1);
        } else if (char === "`" || char === "\"") {
            push("identifier", skipQuoted(sql, index, options));
        } else if (char === "'") {
            push("string", skipQuoted(sql, index, options));
        } else if (char === "(") {
            push("group", skipGroup(sql, index, options));
        } else if (char === "/" && sql[index + 1] === "*") {
            push("comment", skipComment(sql, index));
        } else {
            let end = index;
            while (end < sql.length && !/[\s,)]/.test(sql[end])) {
                if (sql[end] === "'" || sql[end] === "\"" || sql[end] === "`") {
                    end = skipQuoted(sql, end, options);
                } else if (sql[end] === "(") {
                    end = skipGroup(sql, end, options);
                } else if (sql[end] === "/" && sql[end + 1] === "*") {
                    break;
                } else {
                    ++end;
                }
            }
            push("word", Math.max(end, index + 1));
        }
    }

    return result;
};

const splitAtCommas = (tokens: ISqlToken[]): ISqlToken[][] => {
    const result: ISqlToken[][] = [[]];
    tokens.forEach((token) => {
        if (token.type === "comma") {
            result.push([]);
        } else {
            result[result.length - 1].push(token);
        }
    });

    return result.filter((list) => {
        return list.length > 0;
    });
};

const joinTokens = (tokens: ISqlToken[]): string => {
    return tokens.map((token) => {
        return token.text;
    }).join(" ");
};

/**
 * Creates a column with default values.
 *
 * @param values The values to set.
 *
 * @returns The new column.
 */
export const createColumn = (values: Partial<ITableColumn> = {}): ITableColumn => {
    return {
        id: createTableObjectId(),
        name: "",
        type: "",
        charset: "",
        collation: "",
        notNull: false,
        autoIncrement: false,
        defaultValue: "",
        onUpdate: "",
        comment: "",
        expression: "",
        stored: false,
        extra: "",
        ...values,
    };
};

const parseColumn = (tokens: ISqlToken[], options: ISqlGenerationOptions): ITableColumn => {
    const column = createColumn({ name: unquote(tokens[0].text, options), type: tokens[1]?.text ?? "" });
    const extra: string[] = [];

    let index = 2;
    const wordAt = (offset: number): string => {
        const token = tokens.at(index + offset);

        return token?.type === "word" ? token.text.toUpperCase() : "";
    };

    while (["UNSIGNED", "SIGNED", "ZEROFILL", "PRECISION", "VARYING"].includes(wordAt(0))) {
        column.type += ` ${tokens[index++].text}`;
    }

    // MariaDB only accepts this attribute directly after the type.
    const typeSuffix = tokens.at(index);
    if (typeSuffix?.type === "comment" && typeSuffix.text.toUpperCase().includes("COMPRESSED")) {
        column.type += ` ${typeSuffix.text}`;
        ++index;
    }

    while (index < tokens.length) {
        const next = tokens.at(index + 1);
        switch (wordAt(0)) {
            case "CHARACTER": {
                column.charset = tokens.at(index + 2)?.text ?? "";
                index += 3;
                break;
            }

            case "COLLATE": {
                column.collation = next?.text ?? "";
                index += 2;
                break;
            }

            case "NOT": {
                column.notNull = true;
                index += 2;
                break;
            }

            case "NULL": {
                ++index;
                break;
            }

            case "DEFAULT": {
                column.defaultValue = next?.text ?? "";
                index += 2;
                break;
            }

            case "AUTO_INCREMENT": {
                column.autoIncrement = true;
                ++index;
                break;
            }

            case "ON": {
                column.onUpdate = tokens.at(index + 2)?.text ?? "";
                index += 3;
                break;
            }

            case "COMMENT": {
                column.comment = unquote(next?.text ?? "", options);
                index += 2;
                break;
            }

            case "GENERATED": {
                const expression = tokens.at(index + 3);
                if (expression?.type === "group") {
                    column.expression = expression.text.substring(1, expression.text.length - 1);
                    index += 4;
                    if (["VIRTUAL", "STORED", "PERSISTENT"].includes(wordAt(0))) {
                        column.stored = wordAt(0) !== "VIRTUAL";
                        ++index;
                    }
                } else { // Columns for system versioned tables.
                    extra.push(joinTokens(tokens.slice(index, index + 5)));
                    index += 5;
                }
                break;
            }

            default: {
                extra.push(tokens[index++].text);
            }
        }
    }

    column.extra = extra.join(" ");

    return column;
};

const parseIndex = (tokens: ISqlToken[], columns: ITableColumn[], options: ISqlGenerationOptions): ITableIndex => {
    const kind = indexKinds.get(tokens[0].text.toUpperCase())!;
    const groupIndex = tokens.findIndex((token) => {
        return token.type === "group";
    });
    if (groupIndex < 0) {
        throw new Error(`Cannot read the index definition: ${joinTokens(tokens)}`);
    }

    const nameToken = tokens.slice(1, groupIndex).find((token) => {
        return token.type === "identifier" || !["KEY", "INDEX"].includes(token.text.toUpperCase());
    });

    const group = tokens[groupIndex].text;
    const parts = splitAtCommas(tokenize(group.substring(1, group.length - 1), options)).map((part) => {
        const result: ITableIndexPart = { length: "", descending: false, extra: "" };

        const [first, ...rest] = part;
        if (first.type === "group") {
            result.expression = first.text;
        } else {
            let name = first.text;
            if (first.type === "word") { // Without quotes the length is part of the word.
                const match = /^([^(]+)\((\d+)\)$/.exec(name);
                if (match) {
                    name = match[1];
                    result.length = match[2];
                }
            }
            name = unquote(name, options).toLowerCase();

            const column = columns.find((candidate) => {
                return candidate.name.toLowerCase() === name;
            });
            if (!column) {
                throw new Error(`Cannot find the indexed column ${name}.`);
            }
            result.columnId = column.id;
        }

        if (rest.length > 0 && rest[0].type === "group") {
            result.length = rest.shift()!.text.slice(1, -1);
        }

        const extra: string[] = [];
        rest.forEach((token) => {
            switch (token.text.toUpperCase()) {
                case "DESC": {
                    result.descending = true;
                    break;
                }

                case "ASC": {
                    break;
                }

                default: {
                    extra.push(token.text);
                }
            }
        });
        result.extra = extra.join(" ");

        return result;
    });

    return {
        id: createTableObjectId(),
        name: kind === "PRIMARY" ? "PRIMARY" : unquote(nameToken?.text ?? "", options),
        kind,
        parts,
        options: joinTokens(tokens.slice(groupIndex + 1)),
    };
};

/**
 * Reads the result of a SHOW CREATE TABLE statement.
 *
 * @param sql The CREATE TABLE statement.
 * @param options Details about the server.
 *
 * @returns The table definition.
 */
export const parseCreateTable = (sql: string, options: ISqlGenerationOptions = {}): ITableDefinition => {
    const tokens = tokenize(sql, options);
    const bodyIndex = tokens.findIndex((token) => {
        return token.type === "group";
    });
    if (bodyIndex < 1 || tokens[0].text.toUpperCase() !== "CREATE") {
        throw new Error("Cannot read the table definition.");
    }

    const body = tokens[bodyIndex].text;
    const elements = splitAtCommas(tokenize(body.substring(1, body.length - 1), options));
    const columns: ITableColumn[] = [];
    const indexElements: ISqlToken[][] = [];
    elements.forEach((element) => {
        const keyword = element[0].type === "word" ? element[0].text.toUpperCase() : "";
        if (indexKinds.has(keyword)) {
            indexElements.push(element);
        } else if (!otherTableElements.has(keyword)) {
            columns.push(parseColumn(element, options));
        }
    });

    const commentToken = tokens.slice(bodyIndex + 1).find((token) => {
        return token.type === "word" && token.text.toUpperCase().startsWith("COMMENT='");
    });

    return {
        name: unquote(tokens[bodyIndex - 1].text, options),
        comment: commentToken ? unquote(commentToken.text.substring("COMMENT=".length), options) : "",
        columns,
        indexes: indexElements.map((element) => {
            return parseIndex(element, columns, options);
        }),
    };
};

/**
 * Creates the SQL for a default value. Users can enter plain text for text and date types, which is quoted here.
 * Literals, functions and expressions in parentheses stay as they are.
 *
 * @param column The column with the value.
 * @param options Details about the server.
 *
 * @returns The SQL expression.
 */
const formatDefaultValue = (column: ITableColumn, options: ISqlGenerationOptions): string => {
    const value = column.defaultValue.trim();
    const keywords = /^(?:null|true|false|current_\w+|localtime(?:stamp)?)$/i;
    const isSql = keywords.test(value) || /^(?:(?:[a-z_]\w*)?\(.*\)|\w*'.*'|".*")$/is.test(value);
    if (!isSql && (textTypes.test(column.type) || temporalTypes.test(column.type))) {
        return quoteText(value, options);
    }

    return value;
};

/**
 * Creates the definition of a column without its name.
 *
 * @param column The column.
 * @param options Details about the server.
 *
 * @returns The SQL text.
 */
export const columnDefinitionToSql = (column: ITableColumn, options: ISqlGenerationOptions = {}): string => {
    const parts = [column.type.trim()];

    // A character set is only valid for text types. Enum and set are also text types here.
    if (textTypes.test(column.type)) {
        if (column.charset.trim()) {
            parts.push(`CHARACTER SET ${column.charset.trim()}`);
        }

        if (column.collation.trim()) {
            parts.push(`COLLATE ${column.collation.trim()}`);
        }
    }

    const isGenerated = column.expression.trim().length > 0;
    if (isGenerated) {
        parts.push(`GENERATED ALWAYS AS (${column.expression.trim()}) ${column.stored ? "STORED" : "VIRTUAL"}`);
    }

    if (column.notNull) {
        parts.push("NOT NULL");
    } else if (!isGenerated) {
        // Depending on the server settings timestamp columns are otherwise implicitly not nullable.
        parts.push("NULL");
    }

    if (!isGenerated) {
        if (column.defaultValue.trim()) {
            parts.push(`DEFAULT ${formatDefaultValue(column, options)}`);
        }

        if (column.onUpdate.trim()) {
            parts.push(`ON UPDATE ${column.onUpdate.trim()}`);
        }

        if (column.autoIncrement) {
            parts.push("AUTO_INCREMENT");
        }
    }

    if (column.comment) {
        parts.push(`COMMENT ${quoteText(column.comment, options)}`);
    }

    // MariaDB adds this check to JSON columns, which makes no sense anymore when the type was changed.
    const isJsonCheck = /^check \(json_valid\(.*\)\)$/i.test(column.extra.trim());
    if (column.extra.trim() && (!isJsonCheck || /^(?:longtext|json)\b/i.test(column.type.trim()))) {
        parts.push(column.extra.trim());
    }

    return parts.join(" ");
};

const indexToSql = (index: ITableIndex, columns: ITableColumn[]): string => {
    const parts = index.parts.map((part) => {
        const column = columns.find((candidate) => {
            return candidate.id === part.columnId;
        });

        let result = part.expression ?? quoteName(column?.name.trim() ?? "");
        if (part.length) {
            result += `(${part.length})`;
        }

        if (part.descending) {
            result += " DESC";
        }

        return part.extra ? `${result} ${part.extra}` : result;
    }).join(", ");

    let prefix;
    switch (index.kind) {
        case "PRIMARY": {
            prefix = "PRIMARY KEY";
            break;
        }

        case "INDEX": {
            prefix = `INDEX ${quoteName(index.name.trim())}`;
            break;
        }

        default: {
            prefix = `${index.kind} INDEX ${quoteName(index.name.trim())}`;
        }
    }

    return `${prefix} (${parts})${index.options.trim() ? ` ${index.options.trim()}` : ""}`;
};

/**
 * Creates the statement to create a new table.
 *
 * @param schema The schema for the new table.
 * @param table The table definition.
 * @param options Details about the server.
 *
 * @returns The CREATE TABLE statement.
 */
export const createTableToSql = (schema: string, table: ITableDefinition,
    options: ISqlGenerationOptions = {}): string => {
    const elements = [
        ...table.columns.map((column) => {
            return `${quoteName(column.name.trim())} ${columnDefinitionToSql(column, options)}`;
        }),
        ...table.indexes.map((index) => {
            return indexToSql(index, table.columns);
        }),
    ];

    const comment = table.comment ? ` COMMENT=${quoteText(table.comment, options)}` : "";

    const name = `${quoteName(schema)}.${quoteName(table.name.trim())}`;

    return `CREATE TABLE ${name} (\n  ${elements.join(",\n  ")}\n)${comment}`;
};

/**
 * Determines which columns can stay at their position, so that only the others have to be moved. These are the
 * columns of the longest increasing subsequence of the original positions.
 *
 * @param positions The original positions in their new order.
 *
 * @returns The original positions of the columns that don't need to be moved.
 */
const findStationaryPositions = (positions: number[]): Set<number> => {
    const lengths: number[] = [];
    const previous: number[] = [];
    let best = -1;
    positions.forEach((position, index) => {
        lengths[index] = 1;
        previous[index] = -1;
        for (let i = 0; i < index; ++i) {
            if (positions[i] < position && lengths[i] + 1 > lengths[index]) {
                lengths[index] = lengths[i] + 1;
                previous[index] = i;
            }
        }

        if (best < 0 || lengths[index] > lengths[best]) {
            best = index;
        }
    });

    const result = new Set<number>();
    while (best >= 0) {
        result.add(positions[best]);
        best = previous[best];
    }

    return result;
};

/**
 * Creates a text which is the same for indexes with the same content, independent of the names of the columns.
 *
 * @param index The index to describe.
 *
 * @returns The description of the index.
 */
const indexSignature = (index: ITableIndex): string => {
    return JSON.stringify([index.kind, index.options.trim(), index.parts.map((part) => {
        return [part.columnId, part.expression, part.length, part.descending, part.extra];
    })]);
};

/**
 * Creates the statement to change an existing table.
 *
 * @param schema The schema of the table.
 * @param original The definition of the table on the server.
 * @param changed The new definition. Columns and indexes are matched by their id.
 * @param options Details about the server.
 *
 * @returns The ALTER TABLE statement or an empty string if there are no changes.
 */
export const alterTableToSql = (schema: string, original: ITableDefinition, changed: ITableDefinition,
    options: ISqlGenerationOptions = {}): string => {
    const clauses: string[] = [];
    const addedIndexes: string[] = [];

    // Indexes.
    original.indexes.forEach((index) => {
        const exists = changed.indexes.some((candidate) => {
            return candidate.id === index.id;
        });
        if (!exists) {
            clauses.push(index.kind === "PRIMARY" ? "DROP PRIMARY KEY" : `DROP INDEX ${quoteName(index.name)}`);
        }
    });

    changed.indexes.forEach((index) => {
        const old = original.indexes.find((candidate) => {
            return candidate.id === index.id;
        });
        const name = index.name.trim();
        if (old) {
            const sameContent = indexSignature(old) === indexSignature(index);
            if (sameContent && (old.name === name || index.kind === "PRIMARY")) {
                return;
            }

            if (sameContent && options.canRenameIndex) {
                clauses.push(`RENAME INDEX ${quoteName(old.name)} TO ${quoteName(name)}`);

                return;
            }

            clauses.push(old.kind === "PRIMARY" ? "DROP PRIMARY KEY" : `DROP INDEX ${quoteName(old.name)}`);
        }

        addedIndexes.push(`ADD ${indexToSql(index, changed.columns)}`);
    });

    // Columns.
    original.columns.forEach((column) => {
        const exists = changed.columns.some((candidate) => {
            return candidate.id === column.id;
        });
        if (!exists) {
            clauses.push(`DROP COLUMN ${quoteName(column.name)}`);
        }
    });

    const originalPositions = new Map(original.columns.map((column, index) => {
        return [column.id, index];
    }));
    const stationary = findStationaryPositions(changed.columns.map((column) => {
        return originalPositions.get(column.id);
    }).filter((position) => {
        return position !== undefined;
    }));

    changed.columns.forEach((column, index) => {
        const name = column.name.trim();
        const definition = columnDefinitionToSql(column, options);
        const position = index === 0 ? "FIRST" : `AFTER ${quoteName(changed.columns[index - 1].name.trim())}`;

        const originalPosition = originalPositions.get(column.id);
        if (originalPosition === undefined) {
            clauses.push(`ADD COLUMN ${quoteName(name)} ${definition} ${position}`);

            return;
        }

        const old = original.columns[originalPosition];
        const isMoved = !stationary.has(originalPosition);
        if (!isMoved && old.name === name && columnDefinitionToSql(old, options) === definition) {
            return;
        }

        const action = old.name === name
            ? `MODIFY COLUMN ${quoteName(name)}`
            : `CHANGE COLUMN ${quoteName(old.name)} ${quoteName(name)}`;

        // Check constraints of the column itself use the column name.
        const newDefinition = old.name === name || !column.extra.includes(quoteName(old.name))
            ? definition
            : columnDefinitionToSql({
                ...column,
                extra: column.extra.replaceAll(quoteName(old.name), quoteName(name)),
            }, options);
        clauses.push(`${action} ${newDefinition}${isMoved ? ` ${position}` : ""}`);
    });

    clauses.push(...addedIndexes);

    // Table properties.
    if (original.comment !== changed.comment) {
        clauses.push(`COMMENT=${quoteText(changed.comment, options)}`);
    }

    const newName = changed.name.trim();
    if (original.name !== newName) {
        clauses.push(`RENAME TO ${quoteName(schema)}.${quoteName(newName)}`);
    }

    if (clauses.length === 0) {
        return "";
    }

    return `ALTER TABLE ${quoteName(schema)}.${quoteName(original.name)}\n  ${clauses.join(",\n  ")}`;
};

/**
 * Checks a table definition for problems which can be found without the server.
 *
 * @param table The table definition to check.
 *
 * @returns A list of error messages, which is empty if everything is ok.
 */
export const validateTable = (table: ITableDefinition): string[] => {
    const result: string[] = [];
    if (!table.name.trim()) {
        result.push("The table needs a name.");
    }

    if (table.columns.length === 0) {
        result.push("The table needs at least one column.");
    }

    const checkNames = (type: string, names: string[]): void => {
        const usedNames = new Set<string>();
        names.forEach((name) => {
            const key = name.trim().toLowerCase();
            if (key && usedNames.has(key)) {
                result.push(`There is more than one ${type} with the name "${name.trim()}".`);
            }
            usedNames.add(key);
        });
        if (usedNames.has("")) {
            result.push(`Every ${type} needs a name.`);
        }
    };

    checkNames("column", table.columns.map((column) => {
        return column.name;
    }));
    checkNames("index", table.indexes.map((index) => {
        return index.name;
    }));

    table.columns.forEach((column) => {
        if (!column.type.trim()) {
            result.push(`The column "${column.name.trim()}" needs a data type.`);
        }
    });

    table.indexes.forEach((index) => {
        if (index.parts.length === 0) {
            result.push(`The index "${index.name.trim()}" needs at least one column.`);
        }
    });

    const autoIncrementColumns = table.columns.filter((column) => {
        return column.autoIncrement;
    });
    if (autoIncrementColumns.length > 1) {
        result.push("Only one column can be an auto increment column.");
    } else if (autoIncrementColumns.length === 1) {
        const isIndexed = table.indexes.some((index) => {
            return index.parts.some((part) => {
                return part.columnId === autoIncrementColumns[0].id;
            });
        });
        if (!isIndexed) {
            result.push("The auto increment column must be part of the primary key or another index.");
        }
    }

    return result;
};

/**
 * Adds a column to the primary key or removes it.
 *
 * @param table The table to change.
 * @param columnId The column to add or remove.
 *
 * @returns The changed table definition.
 */
export const togglePrimaryKey = (table: ITableDefinition, columnId: number): ITableDefinition => {
    const primaryKey = table.indexes.find((index) => {
        return index.kind === "PRIMARY";
    });
    const isPart = primaryKey?.parts.some((part) => {
        return part.columnId === columnId;
    }) ?? false;

    if (isPart) {
        return {
            ...table,
            indexes: table.indexes.map((index) => {
                return index !== primaryKey ? index : {
                    ...index,
                    parts: index.parts.filter((part) => {
                        return part.columnId !== columnId;
                    }),
                };
            }).filter((index) => {
                return index.parts.length > 0 || index.kind !== "PRIMARY";
            }),
        };
    }

    const newPart: ITableIndexPart = { columnId, length: "", descending: false, extra: "" };

    return {
        ...table,

        // All columns of a primary key are implicitly not nullable.
        columns: table.columns.map((column) => {
            return column.id !== columnId ? column : {
                ...column,
                notNull: true,
                defaultValue: column.defaultValue.trim().toUpperCase() === "NULL" ? "" : column.defaultValue,
            };
        }),
        indexes: primaryKey
            ? table.indexes.map((index) => {
                return index !== primaryKey ? index : { ...index, parts: [...index.parts, newPart] };
            })
            : [
                { id: createTableObjectId(), name: "PRIMARY", kind: "PRIMARY", parts: [newPart], options: "" },
                ...table.indexes,
            ],
    };
};

/**
 * Removes a column from the table and all its indexes. Indexes without any column are removed too.
 *
 * @param table The table to change.
 * @param columnId The column to remove.
 *
 * @returns The changed table definition.
 */
export const removeColumn = (table: ITableDefinition, columnId: number): ITableDefinition => {
    return {
        ...table,
        columns: table.columns.filter((column) => {
            return column.id !== columnId;
        }),
        indexes: table.indexes.map((index) => {
            const parts = index.parts.filter((part) => {
                return part.columnId !== columnId;
            });

            return parts.length === index.parts.length ? index : { ...index, parts };
        }).filter((index) => {
            return index.parts.length > 0;
        }),
    };
};
