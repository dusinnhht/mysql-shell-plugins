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

import { describe, expect, it } from "vitest";

import {
    alterTableToSql, columnDefinitionToSql, createColumn, createTableObjectId, createTableToSql, parseCreateTable,
    quoteText, removeColumn, togglePrimaryKey, validateTable, type ITableDefinition,
} from "../../../../modules/db-editor/TableEditor/TableDefinition.js";

const mariaDbTable = `CREATE TABLE \`odd \`\` (t,)\` (
  \`id\` int(10) unsigned NOT NULL AUTO_INCREMENT,
  \`name\` varchar(50) CHARACTER SET latin2 COLLATE latin2_hungarian_ci NOT NULL DEFAULT 'a''b\\\\c,('`
    + ` COMMENT 'it''s, (x)\\n2',
  \`kind\` enum('a','b,c','d'')') DEFAULT 'b,c',
  \`changed\` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  \`data\` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL CHECK (json_valid(\`data\`)),
  \`packed\` varchar(200) /*M!100301 COMPRESSED*/ DEFAULT NULL,
  \`twice\` int(11) GENERATED ALWAYS AS (\`id\` * 2) VIRTUAL,
  PRIMARY KEY (\`id\`),
  UNIQUE KEY \`u1\` (\`name\`(10),\`kind\`),
  KEY \`i2\` (\`changed\` DESC) USING BTREE COMMENT 'idx, (c)',
  CONSTRAINT \`fk\` FOREIGN KEY (\`id\`) REFERENCES \`p\` (\`id\`)
) ENGINE=InnoDB AUTO_INCREMENT=5 DEFAULT CHARSET=utf8mb4 COMMENT='my ''table'''`;

const mySqlTable = `CREATE TABLE \`t\` (
  \`a\` int NOT NULL,
  \`b\` varchar(20) DEFAULT (uuid()),
  \`c\` point NOT NULL /*!80003 SRID 4326 */,
  \`d\` int DEFAULT '5' /*!80023 INVISIBLE */,
  KEY \`f\` (((\`a\` + 1)),\`b\`),
  KEY \`g\` (\`d\`) /*!80000 INVISIBLE */
) ENGINE=InnoDB`;

const simpleTable = "CREATE TABLE `t` (\n  `a` int NOT NULL,\n  `b` int DEFAULT NULL,\n  `c` int DEFAULT NULL,\n"
    + "  `d` int DEFAULT NULL,\n  PRIMARY KEY (`a`),\n  KEY `i` (`b`)\n) ENGINE=InnoDB";

const change = (original: ITableDefinition, modify: (table: ITableDefinition) => void): ITableDefinition => {
    const result = structuredClone(original);
    modify(result);

    return result;
};

describe("TableDefinition", () => {
    it("Reads a MariaDB table", () => {
        const table = parseCreateTable(mariaDbTable);

        expect(table.name).toBe("odd ` (t,)");
        expect(table.comment).toBe("my 'table'");
        expect(table.columns.map((column) => {
            return column.name;
        })).toEqual(["id", "name", "kind", "changed", "data", "packed", "twice"]);

        const [id, name, kind, changed, data, packed, twice] = table.columns;
        expect(id).toMatchObject({ type: "int(10) unsigned", notNull: true, autoIncrement: true });
        expect(name).toMatchObject({
            charset: "latin2", collation: "latin2_hungarian_ci", defaultValue: "'a''b\\\\c,('", comment: "it's, (x)\n2",
        });
        expect(kind).toMatchObject({ type: "enum('a','b,c','d'')')", notNull: false, defaultValue: "'b,c'" });
        expect(changed).toMatchObject({ defaultValue: "current_timestamp()", onUpdate: "current_timestamp()" });
        expect(data.extra).toBe("CHECK (json_valid(`data`))");
        expect(packed.type).toBe("varchar(200) /*M!100301 COMPRESSED*/");
        expect(twice).toMatchObject({ expression: "`id` * 2", stored: false });

        expect(table.indexes).toMatchObject([
            { kind: "PRIMARY", parts: [{ columnId: id.id }] },
            { kind: "UNIQUE", name: "u1", parts: [{ columnId: name.id, length: "10" }, { columnId: kind.id }] },
            {
                kind: "INDEX", name: "i2", parts: [{ columnId: changed.id, descending: true }],
                options: "USING BTREE COMMENT 'idx, (c)'",
            },
        ]);
    });

    it("Keeps attributes it does not know", () => {
        const table = parseCreateTable(mySqlTable);

        expect(table.columns.map((column) => {
            return columnDefinitionToSql(column);
        })).toEqual([
            "int NOT NULL",
            "varchar(20) NULL DEFAULT (uuid())",
            "point NOT NULL /*!80003 SRID 4326 */",
            "int NULL DEFAULT '5' /*!80023 INVISIBLE */",
        ]);
        expect(table.indexes[0].parts[0].expression).toBe("((`a` + 1))");
        expect(table.indexes[1].options).toBe("/*!80000 INVISIBLE */");
    });

    it("Rejects text which is no table definition", () => {
        expect(() => {
            parseCreateTable("CREATE VIEW `v` AS select 1");
        }).toThrow();
        expect(() => {
            parseCreateTable("CREATE TABLE `t` (`a` int DEFAULT 'x");
        }).toThrow("unterminated");
    });

    it("Creates no statement without changes", () => {
        [mariaDbTable, mySqlTable, simpleTable].forEach((sql) => {
            const table = parseCreateTable(sql);
            expect(alterTableToSql("s", table, structuredClone(table))).toBe("");
        });
    });

    it("Moves only the columns that changed their position", () => {
        const table = parseCreateTable(simpleTable);
        const toFront = change(table, ({ columns }) => {
            columns.unshift(columns.pop()!);
        });
        expect(alterTableToSql("s", table, toFront)).toBe(
            "ALTER TABLE `s`.`t`\n  MODIFY COLUMN `d` int NULL DEFAULT NULL FIRST");

        const toEnd = change(table, ({ columns }) => {
            columns.push(columns.shift()!);
        });
        expect(alterTableToSql("s", table, toEnd)).toBe(
            "ALTER TABLE `s`.`t`\n  MODIFY COLUMN `a` int NOT NULL AFTER `d`");
    });

    it("Adds, renames, changes and drops columns", () => {
        const table = parseCreateTable(simpleTable);
        const changed = change(table, ({ columns }) => {
            columns[1].name = "b2";
            columns[2].type = "bigint";
            columns.pop();
            columns.splice(2, 0, createColumn({ name: "n", type: "VARCHAR(10)", defaultValue: "it's" }));
        });

        // The index follows the renamed column automatically.
        expect(alterTableToSql("s", table, changed)).toBe("ALTER TABLE `s`.`t`\n"
            + "  DROP COLUMN `d`,\n"
            + "  CHANGE COLUMN `b` `b2` int NULL DEFAULT NULL,\n"
            + "  ADD COLUMN `n` VARCHAR(10) NULL DEFAULT 'it''s' AFTER `b2`,\n"
            + "  MODIFY COLUMN `c` bigint NULL DEFAULT NULL");
    });

    it("Uses the new column name in its own check constraint", () => {
        const table = parseCreateTable(mariaDbTable);
        const renamed = change(table, ({ columns }) => {
            columns[4].name = "json";
        });
        expect(alterTableToSql("s", table, renamed)).toContain("CHECK (json_valid(`json`))");

        const otherType = change(table, ({ columns }) => {
            columns[4].type = "int";
        });
        const sql = alterTableToSql("s", table, otherType);
        expect(sql).toContain("MODIFY COLUMN `data` int NULL DEFAULT NULL");
        expect(sql).not.toContain("json_valid");
    });

    it("Changes indexes", () => {
        const table = parseCreateTable(simpleTable);
        const renamed = change(table, ({ indexes }) => {
            indexes[1].name = "j";
        });
        expect(alterTableToSql("s", table, renamed, { canRenameIndex: true })).toBe(
            "ALTER TABLE `s`.`t`\n  RENAME INDEX `i` TO `j`");
        expect(alterTableToSql("s", table, renamed)).toBe(
            "ALTER TABLE `s`.`t`\n  DROP INDEX `i`,\n  ADD INDEX `j` (`b`)");

        const changed = change(table, ({ columns, indexes }) => {
            indexes[0].parts.push({ columnId: columns[1].id, length: "", descending: false, extra: "" });
            indexes[1].kind = "UNIQUE";
            indexes[1].parts[0].descending = true;
        });
        expect(alterTableToSql("s", table, changed, { canRenameIndex: true })).toBe("ALTER TABLE `s`.`t`\n"
            + "  DROP PRIMARY KEY,\n  DROP INDEX `i`,\n"
            + "  ADD PRIMARY KEY (`a`, `b`),\n  ADD UNIQUE INDEX `i` (`b` DESC)");
    });

    it("Changes the table itself", () => {
        const table = parseCreateTable(simpleTable);
        expect(alterTableToSql("s", table, { ...table, name: "x`y", comment: "100% 'ok'" })).toBe(
            "ALTER TABLE `s`.`t`\n  COMMENT='100% ''ok''',\n  RENAME TO `s`.`x``y`");
    });

    it("Creates a new table", () => {
        const id = createColumn({ name: "id", type: "INT", autoIncrement: true });
        const name = createColumn({ name: "name", type: "VARCHAR(45)", charset: "utf8mb4" });
        const table = togglePrimaryKey({ name: "t", comment: "c", columns: [id, name], indexes: [] }, id.id);
        table.indexes.push({
            id: createTableObjectId(), name: "n", kind: "INDEX", options: "",
            parts: [{ columnId: name.id, length: "5", descending: false, extra: "" }],
        });

        expect(validateTable(table)).toEqual([]);
        expect(createTableToSql("s", table)).toBe("CREATE TABLE `s`.`t` (\n"
            + "  `id` INT NOT NULL AUTO_INCREMENT,\n"
            + "  `name` VARCHAR(45) CHARACTER SET utf8mb4 NULL,\n"
            + "  PRIMARY KEY (`id`),\n"
            + "  INDEX `n` (`name`(5))\n"
            + ") COMMENT='c'");
    });

    it("Quotes plain text as default value", () => {
        const format = (type: string, defaultValue: string): string => {
            return columnDefinitionToSql(createColumn({ type, defaultValue })).replace(`${type} NULL DEFAULT `, "");
        };

        expect(format("VARCHAR(10)", "open")).toBe("'open'");
        expect(format("DATE", "2024-01-01")).toBe("'2024-01-01'");
        expect(format("VARCHAR(10)", "'it''s'")).toBe("'it''s'");
        expect(format("VARCHAR(10)", "null")).toBe("null");
        expect(format("DATETIME", "CURRENT_TIMESTAMP")).toBe("CURRENT_TIMESTAMP");
        expect(format("DATETIME(3)", "now(3)")).toBe("now(3)");
        expect(format("INT", "5")).toBe("5");
    });

    it("Handles backslashes depending on the SQL mode", () => {
        expect(quoteText("a\\b'c\n%")).toBe("'a\\\\b''c\\n%'");
        expect(quoteText("a\\b'c\n%", { noBackslashEscapes: true })).toBe("'a\\b''c\n%'");

        const table = parseCreateTable("CREATE TABLE \"t\" (\"a\" int COMMENT 'x\\', \"b\" int)",
            { noBackslashEscapes: true });
        expect(table.columns).toMatchObject([{ name: "a", comment: "x\\" }, { name: "b" }]);
    });

    it("Keeps indexes consistent when columns are removed", () => {
        const table = parseCreateTable(simpleTable);
        const result = removeColumn(table, table.columns[1].id);

        expect(result.columns).toHaveLength(3);
        expect(result.indexes.map((index) => {
            return index.kind;
        })).toEqual(["PRIMARY"]);
        expect(togglePrimaryKey(result, table.columns[0].id).indexes).toEqual([]);
    });

    it("Finds problems", () => {
        const table: ITableDefinition = {
            name: " ",
            comment: "",
            columns: [
                createColumn({ name: "a", type: "INT", autoIncrement: true }),
                createColumn({ name: "A", type: "" }),
                createColumn(),
            ],
            indexes: [{ id: createTableObjectId(), name: "i", kind: "INDEX", parts: [], options: "" }],
        };

        expect(validateTable(table)).toEqual([
            "The table needs a name.",
            "There is more than one column with the name \"A\".",
            "Every column needs a name.",
            "The column \"A\" needs a data type.",
            "The column \"\" needs a data type.",
            "The index \"i\" needs at least one column.",
            "The auto increment column must be part of the primary key or another index.",
        ]);
        expect(validateTable({ name: "t", comment: "", columns: [], indexes: [] })).toEqual([
            "The table needs at least one column.",
        ]);
    });
});
