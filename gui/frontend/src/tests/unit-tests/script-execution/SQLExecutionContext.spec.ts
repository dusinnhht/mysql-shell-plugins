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

import { describe, expect, it, vi } from "vitest";

import { Monaco, Range } from "../../../components/ui/CodeEditor/index.js";
import { StatementFinishState, type IStatementSpan } from "../../../parsing/parser-common.js";
import type { PresentationInterface } from "../../../script-execution/PresentationInterface.js";
import { SQLExecutionContext } from "../../../script-execution/SQLExecutionContext.js";

describe("SQL execution context", () => {
    const code = "select 1;\nselect 2;\nselect 3;";

    // Like the statement splitter does, include the line break before a statement in its span.
    const spans = [[0, 9], [9, 10], [19, 10]].map(([start, length]): IStatementSpan => {
        return {
            delimiter: ";",
            span: { start, length },
            contentStart: start === 0 ? 0 : start + 1,
            state: StatementFinishState.Complete,
        };
    });

    const executedStatements = async (selection: Range): Promise<string[]> => {
        const model = Monaco.createModel(code, "mysql");
        const presentation = {
            model,
            codeOffset: 0,
            markLines: vi.fn(),
            dispose: vi.fn(),
            backend: {
                getModel: () => {
                    return model;
                },
                getSelection: () => {
                    return selection;
                },
            },
        } as unknown as PresentationInterface;
        const context = new SQLExecutionContext(presentation, "dbEditor", 80400, "", "", undefined, spans);
        const statements = await context.getExecutableStatements();
        context.dispose();
        model.dispose();

        return statements.map((statement) => {
            return statement.text.trim().replace(";", "");
        });
    };

    it("runs all statements without a selection", async () => {
        expect(await executedStatements(new Range(2, 3, 2, 3))).toEqual(["select 1", "select 2", "select 3"]);
    });

    it("runs only statements touched by the selection", async () => {
        expect(await executedStatements(new Range(1, 3, 2, 3))).toEqual(["select 1", "select 2"]);
        expect(await executedStatements(new Range(2, 8, 2, 9))).toEqual(["select 2"]);
    });

    it("does not run the statement after a selection of entire lines", async () => {
        expect(await executedStatements(new Range(1, 1, 3, 1))).toEqual(["select 1", "select 2"]);
        expect(await executedStatements(new Range(1, 1, 2, 1))).toEqual(["select 1"]);
    });
});
