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

import { act, fireEvent, render, waitFor } from "@testing-library/preact";
import { createRef } from "preact";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TableEditorDialog } from "../../../../modules/db-editor/TableEditor/TableEditorDialog.js";
import type { ShellInterfaceSqlEditor } from "../../../../supplement/ShellInterface/ShellInterfaceSqlEditor.js";

const tableSql = "CREATE TABLE `t` (\n  `a` int NOT NULL,\n  `b` int DEFAULT NULL,\n  PRIMARY KEY (`a`)\n"
    + ") ENGINE=InnoDB AUTO_INCREMENT=3";

/**
 * Creates a fake connection.
 *
 * @param createStatements The results for SHOW CREATE TABLE. The last one is used for all further calls.
 * @param error The error for statements that change something.
 *
 * @returns The executed statements and the connection.
 */
const createBackend = (createStatements: string[],
    error?: string): { statements: string[]; backend: ShellInterfaceSqlEditor; } => {
    const statements: string[] = [];
    const executeService = vi.fn((sql: string) => {
        if (sql.startsWith("SELECT")) {
            return Promise.resolve({ rows: [["STRICT_TRANS_TABLES", "10.11.9-MariaDB"]] });
        }

        if (sql.startsWith("SHOW CREATE")) {
            const text = createStatements.length > 1 ? createStatements.shift() : createStatements[0];

            return Promise.resolve({ rows: [["t", text]] });
        }

        statements.push(sql);
        if (error && !sql.startsWith("SET")) {
            return Promise.reject(new Error(error));
        }

        return Promise.resolve({ rows: [] });
    });

    return { statements, backend: { executeService } as unknown as ShellInterfaceSqlEditor };
};

const get = <T extends HTMLElement>(selector: string): T => {
    const element = document.querySelector<T>(selector);
    if (!element) {
        throw new Error(`Cannot find ${selector}`);
    }

    return element;
};

const click = async (selector: string): Promise<void> => {
    await act(() => {
        fireEvent.click(get(selector));
    });
};

const type = async (selector: string, value: string): Promise<void> => {
    await act(() => {
        fireEvent.input(get(selector), { target: { value } });
    });
};

const open = async (backend: ShellInterfaceSqlEditor, table?: string) => {
    const ref = createRef<TableEditorDialog>();
    const { unmount } = render(<TableEditorDialog ref={ref} />);
    const result = ref.current!.show(backend, "s", table);
    await waitFor(() => {
        get(".columnList tbody tr");
    });

    return { result, unmount };
};

describe("TableEditorDialog", () => {
    let cleanup: (() => void) | undefined;

    afterEach(() => {
        cleanup?.();
        cleanup = undefined;
    });

    it("Executes a change only after the SQL was shown", async () => {
        const { statements, backend } = createBackend([tableSql]);
        const { result, unmount } = await open(backend, "t");
        cleanup = unmount;

        await type("tr:nth-child(2) .name input", "c");
        await click("#tableEditorReview");

        // The syntax highlighter uses non-breaking spaces.
        const sql = get("#tableEditorSql").textContent?.replaceAll("\u00a0", " ");
        expect(sql).toContain("CHANGE COLUMN `b` `c` int NULL DEFAULT NULL");
        expect(statements).toEqual([]);

        await click("#tableEditorApply");

        expect(await result).toBe("t");
        expect(statements).toEqual([
            "SET SESSION lock_wait_timeout = 10",
            "ALTER TABLE `s`.`t`\n  CHANGE COLUMN `b` `c` int NULL DEFAULT NULL",
            "SET SESSION lock_wait_timeout = DEFAULT",
        ]);
    });

    it("Changes nothing when it is cancelled", async () => {
        const { statements, backend } = createBackend([tableSql]);
        const { result, unmount } = await open(backend, "t");
        cleanup = unmount;

        await click("#tableEditorReview");
        expect(get(".messages").textContent).toContain("There are no changes to apply.");

        await click("#tableEditorRemoveColumn");
        await click("#tableEditorReview");
        expect(get(".warning").textContent).toContain("\"a\" deletes all its data");

        await click("#tableEditorCancel");
        expect(await result).toBeUndefined();
        expect(statements).toEqual([]);
    });

    it("Keeps the changes after an error", async () => {
        const { statements, backend } = createBackend([tableSql], "Lock wait timeout exceeded");
        const { unmount } = await open(backend, "t");
        cleanup = unmount;

        await type("tr:nth-child(2) .name input", "c");
        await click("#tableEditorReview");
        await click("#tableEditorApply");
        await waitFor(() => {
            expect(get(".messages").textContent).toContain("Another session uses the table.");
        });
        expect(statements.at(-1)).toBe("SET SESSION lock_wait_timeout = DEFAULT");

        await click("#tableEditorBack");
        expect(get<HTMLInputElement>("tr:nth-child(2) .name input").value).toBe("c");
    });

    it("Does not overwrite changes made by others", async () => {
        const { statements, backend } = createBackend([tableSql, tableSql.replace("`b` int", "`b` bigint")]);
        const { unmount } = await open(backend, "t");
        cleanup = unmount;

        await type("tr:nth-child(2) .name input", "c");
        await click("#tableEditorReview");
        await click("#tableEditorApply");
        await waitFor(() => {
            expect(get(".messages").textContent).toContain("was changed on the server in the meantime");
        });
        expect(statements).toEqual([]);
    });

    it("Ignores new rows in the table", async () => {
        const { backend } = createBackend([tableSql, tableSql.replace("AUTO_INCREMENT=3", "AUTO_INCREMENT=4")]);
        const { result, unmount } = await open(backend, "t");
        cleanup = unmount;

        await type("#tableEditorComment", "x");
        await click("#tableEditorReview");
        await click("#tableEditorApply");
        expect(await result).toBe("t");
    });

    it("Offers all data types, independent of the current one", async () => {
        // Not implemented in JSDOM.
        Element.prototype.scrollIntoView = vi.fn();

        const { backend } = createBackend([tableSql]);
        const { unmount } = await open(backend, "t");
        cleanup = unmount;

        const input = "tr:nth-child(2) .type input";
        await type(input, "varchar(30)");
        await click("tr:nth-child(2) .type .arrow");
        await waitFor(() => {
            expect(document.querySelectorAll(".dataTypeList .dropdownItem").length).toBeGreaterThan(20);
        });
        expect(get(".dataTypeList .selected").textContent).toBe("VARCHAR(45)");

        await act(() => {
            fireEvent.keyDown(get(input), { key: "ArrowDown" });
        });
        await act(() => {
            fireEvent.keyDown(get(input), { key: "Enter" });
        });
        expect(get<HTMLInputElement>(input).value).toBe("VARCHAR(255)");
        expect(document.querySelector(".dataTypeList")).toBeNull();

        await click("tr:nth-child(2) .type .arrow");
        await click(".dataTypeList .dropdownItem:first-child");
        expect(get<HTMLInputElement>(input).value).toBe("INT");
    });

    it("Creates a table with an index", async () => {
        const { statements, backend } = createBackend([]);
        const { result, unmount } = await open(backend);
        cleanup = unmount;

        await click("#tableEditorReview");
        expect(get(".messages").textContent).toContain("The table needs a name.");

        await type("#tableEditorName", "new");
        await click("#tableEditorAddColumn");
        await type("tr:nth-child(2) .name input", "name");
        await click("#tableEditorTab-indexes");
        await click("#tableEditorAddIndex");
        await type(".indexList tr:nth-child(2) input", "i1");
        await click("[data-part=\"name\"] .checkbox");
        await click("[data-part=\"id\"] .checkbox");
        await click("#tableEditorReview");
        await click("#tableEditorApply");

        expect(await result).toBe("new");
        expect(statements[1]).toBe("CREATE TABLE `s`.`new` (\n  `id` INT NOT NULL AUTO_INCREMENT,\n"
            + "  `name` VARCHAR(45) NULL DEFAULT NULL,\n  PRIMARY KEY (`id`),\n  INDEX `i1` (`name`, `id`)\n)");
    });
});
