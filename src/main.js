import plugin from "../plugin.json";
import { XppRuntime } from "./runner/runtime.js";

import {
    xppLanguageName,
    xppSnippets,
    toPlainSnippet,
    createXppExtension,
    trimTrailingWhitespace
} from "./xppLanguage.js";

const trimCommand = "xpp.trimTrailing";
const diagnosticsCommand = "xpp.collectDiagnostics";

const commandsApi = acode.require("commands");
const selectionMenuApi = acode.require("selectionMenu");
const settingsApi = acode.require("settings");

const aceSnippets = xppSnippets.map(item => ({
    label: item.label.replace(/^@/, ""),
    ...toPlainSnippet(item.template.replace(/^@/, ""))
}));

function isXppFile(file) {
    const filename = file?.filename || file?.name || "";
    return /\.xo$/i.test(filename);
}

class XppPlugin {
    #languages = null;
    #modes = null;
    #iconStyle = null;

    #aceLoaded = false;

    #runEnabled = false;
    #runLifecycleHandler = null;

    #runRegisteredFiles = new WeakSet();
    #runRegistrationPending = new WeakSet();

    #runCanRunHandlers = new WeakMap();
    #runExecutionHandlers = new WeakMap();

    #runtime = null;
    #pluginBaseUrl = null;

    #consolePage = null;
    #consoleOutput = null;
    #consolePageShown = false;
    #consoleStyleLink = null;
    #consoleStatus = null;
    #consoleProgress = null;

    #runInProgress = false;
    #cancelInput = null;

    #registeredCommands = [];
    #editorCleanup = [];
    #lastSplitTime = 0;
    #selectionMenuAdded = false;
    #saveFileHandler = null;
    #workflowSettings = {
        autoSurround: true,
        autoPairEnter: true,
        trimOnSave: false,
        tabSize: 4
    };

    applyWorkflowSettings(next = {}) {
        this.#workflowSettings = {
            autoSurround: next.autoSurround ?? this.#workflowSettings.autoSurround,
            autoPairEnter: next.autoPairEnter ?? this.#workflowSettings.autoPairEnter,
            trimOnSave: next.trimOnSave ?? this.#workflowSettings.trimOnSave,
            tabSize: Math.max(1, Number(next.tabSize ?? this.#workflowSettings.tabSize) || 4)
        };

        if (this.#workflowSettings.autoSurround) {
            this.#ensureSelectionMenu();
        } else {
            this.#removeSelectionMenu();
        }
    }

    #indentUnit() {
        const size = Math.max(1, Number(this.#workflowSettings.tabSize) || 4);
        return " ".repeat(size);
    }

    #splitPairOnEnter(textBefore, textAfter, indentUnit) {
        const trimmedBefore = textBefore.replace(/\/\/.*$/, "").trimEnd();
        const lastOpen = trimmedBefore.slice(-1);
        const pairs = { "{": "}", "(": ")", "[": "]" };
        const closeChar = pairs[lastOpen];
        if (!closeChar) return null;

        const baseIndent = textBefore.match(/^[ \t]*/)?.[0] || "";
        const leadingAfterSpaces = textAfter.match(/^[ \t]*/)?.[0].length || 0;
        const restAfter = textAfter.slice(leadingAfterSpaces);
        if (!restAfter.startsWith(closeChar)) return null;

        const innerIndent = baseIndent + indentUnit;
        return {
            deleteAfterLen: leadingAfterSpaces,
            insert: `\n${innerIndent}\n${baseIndent}`,
            cursorOffset: 1 + innerIndent.length
        };
    }

    #runEditorCleanups() {
        while (this.#editorCleanup.length) {
            const fn = this.#editorCleanup.pop();
            try {
                fn?.();
            } catch (_) {}
        }
    }

    #forceCodeMirrorSelection(view, targetPos) {
        const setSel = () => {
            try {
                if (!view?.state || !view?.dispatch) return;
                const docLen = view.state.doc.length;
                const pos = Math.max(0, Math.min(docLen, targetPos));
                const cur = view.state.selection.main;
                if (cur.anchor !== pos || cur.head !== pos) {
                    view.dispatch({
                        selection: { anchor: pos, head: pos },
                        scrollIntoView: true,
                        userEvent: "select.splitBlock"
                    });
                }
            } catch (_) {}
        };

        queueMicrotask(setSel);
        setTimeout(setSel, 0);
    }

    #trySplitCodeMirror(view, event) {
        if (!this.#workflowSettings.autoPairEnter) return false;
        if (!isXppFile(editorManager?.activeFile)) return false;
        if (event?.isComposing) return false;

        const now = Date.now();
        if (now - this.#lastSplitTime < 80) return false;

        const { state } = view;
        const sel = state.selection.main;
        if (!sel.empty) return false;

        const line = state.doc.lineAt(sel.head);
        const before = state.sliceDoc(line.from, sel.head);
        const after = state.sliceDoc(sel.head, line.to);

        const split = this.#splitPairOnEnter(before, after, this.#indentUnit());
        if (!split) return false;

        this.#lastSplitTime = now;
        const targetPos = sel.head + split.cursorOffset;

        view.dispatch({
            changes: {
                from: sel.head,
                to: sel.head + split.deleteAfterLen,
                insert: split.insert
            },
            selection: { anchor: targetPos, head: targetPos },
            scrollIntoView: true,
            userEvent: "input.splitBlock"
        });

        this.#forceCodeMirrorSelection(view, targetPos);
        return true;
    }

    #installCodeMirrorWorkflow() {
        const view = this.#getActiveView();
        if (!view?.dom || view.dom.__xppWorkflowInstalled) return;

        const onBeforeInput = event => {
            if (event.inputType !== "insertParagraph" && event.inputType !== "insertLineBreak") {
                return;
            }
            if (this.#trySplitCodeMirror(view, event)) {
                event.preventDefault();
                event.stopImmediatePropagation?.();
            }
        };

        const onKeyDown = event => {
            if (!this.#workflowSettings.autoPairEnter) return;
            if (!isXppFile(editorManager?.activeFile)) return;
            if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;

            if (event.key === "Enter" || event.keyCode === 13) {
                if (this.#trySplitCodeMirror(view, event)) {
                    event.preventDefault();
                    event.stopPropagation();
                    event.stopImmediatePropagation?.();
                }
                return;
            }

            const { state } = view;
            const sel = state.selection.main;
            if (!sel.empty) return;

            const line = state.doc.lineAt(sel.head);
            const before = state.sliceDoc(line.from, sel.head);
            const after = state.sliceDoc(sel.head, line.to);

            const closingMap = { "}": "{", "]": "[", ")": "(" };
            const openChar = closingMap[event.key];
            if (openChar && /^[ \t]+$/.test(before) && after.trim() === "") {
                const step = this.#indentUnit().length;
                const dedented = before.length >= step ? before.slice(step) : "";
                event.preventDefault();
                view.dispatch({
                    changes: { from: line.from, to: sel.head, insert: dedented + event.key },
                    selection: { anchor: line.from + dedented.length + 1 },
                    userEvent: "input.dedent"
                });
                return;
            }

            if (event.key === "Tab" && !event.shiftKey && /^[ \t]*$/.test(before)) {
                const unit = this.#indentUnit();
                event.preventDefault();
                view.dispatch({
                    changes: { from: sel.head, to: sel.head, insert: unit },
                    selection: { anchor: sel.head + unit.length },
                    userEvent: "input.indent"
                });
            }
        };

        view.dom.addEventListener("beforeinput", onBeforeInput, true);
        view.dom.addEventListener("keydown", onKeyDown, true);
        view.dom.__xppWorkflowInstalled = true;

        this.#editorCleanup.push(() => {
            view.dom.removeEventListener("beforeinput", onBeforeInput, true);
            view.dom.removeEventListener("keydown", onKeyDown, true);
            view.dom.__xppWorkflowInstalled = false;
        });
    }

    #installAceEnterSplit(editor) {
        if (!editor?.container || editor.container.__xppEnterSplitInstalled) return;

        const onKeyDown = event => {
            if (!this.#workflowSettings.autoPairEnter) return;
            if (!isXppFile(editorManager?.activeFile)) return;
            if ((event.key !== "Enter" && event.keyCode !== 13) || event.isComposing) return;

            const now = Date.now();
            if (now - this.#lastSplitTime < 80) return;

            const session = editor.session;
            const pos = editor.getCursorPosition();
            const line = session.getLine(pos.row) || "";
            const before = line.slice(0, pos.column);
            const after = line.slice(pos.column);
            const split = this.#splitPairOnEnter(before, after, this.#indentUnit());
            if (!split) return;

            this.#lastSplitTime = now;
            event.preventDefault();
            event.stopPropagation();

            const startIdx = session.doc.positionToIndex(pos);
            if (split.deleteAfterLen > 0) {
                const delStart = session.doc.indexToPosition(startIdx);
                const delEnd = session.doc.indexToPosition(startIdx + split.deleteAfterLen);
                session.doc.remove({ start: delStart, end: delEnd });
            }
            session.doc.insert(pos, split.insert);
            const nextPos = session.doc.indexToPosition(startIdx + split.cursorOffset);
            editor.moveCursorToPosition(nextPos);
            editor.clearSelection();
        };

        editor.container.addEventListener("keydown", onKeyDown, true);
        editor.container.__xppEnterSplitInstalled = true;

        this.#editorCleanup.push(() => {
            editor.container.removeEventListener("keydown", onKeyDown, true);
            editor.container.__xppEnterSplitInstalled = false;
        });
    }

    #getActiveView() {
        const view = editorManager?.editor;
        return view?.state && view?.dispatch ? view : null;
    }

    #surroundWith(open, close) {
        const view = this.#getActiveView();
        if (!view) return false;

        const { state } = view;
        const changes = [];
        const ranges = [];

        for (const r of state.selection.ranges) {
            if (r.empty) {
                changes.push({ from: r.from, insert: open + close });
                ranges.push({ anchor: r.from + open.length });
            } else {
                const selText = state.sliceDoc(r.from, r.to);
                changes.push({
                    from: r.from,
                    to: r.to,
                    insert: open + selText + close
                });
                ranges.push({
                    anchor: r.from + open.length,
                    head: r.to + open.length
                });
            }
        }

        view.dispatch({
            changes,
            selection: { ranges },
            userEvent: "input.surround"
        });
        return true;
    }

    #ensureSelectionMenu() {
        if (this.#selectionMenuAdded || !selectionMenuApi?.add) return;

        selectionMenuApi.add(() => {
            const view = this.#getActiveView();
            if (!view) return;

            const sel = view.state.selection.main;
            if (sel.empty) return;

            const text = view.state.sliceDoc(sel.from, sel.to);
            const wrapped =
                (text.startsWith('"') && text.endsWith('"')) ||
                (text.startsWith("'") && text.endsWith("'"));

            this.#surroundWith(wrapped ? "(" : '"', wrapped ? ")" : '"');
        }, "Wrap", "selected");

        this.#selectionMenuAdded = true;
    }

    #removeSelectionMenu() {
        if (!this.#selectionMenuAdded) return;
        try {
            selectionMenuApi?.remove?.("Wrap");
        } catch (_) {}
        this.#selectionMenuAdded = false;
    }

    #trimDoc() {
        if (typeof trimTrailingWhitespace === "function") {
            try {
                if (trimTrailingWhitespace() !== false) return true;
            } catch (_) {}
        }

        const view = this.#getActiveView();
        if (!view) return false;

        const { doc } = view.state;
        const changes = [];

        for (let i = 1; i <= doc.lines; i++) {
            const line = doc.line(i);
            const trimmed = line.text.replace(/[ \t]+$/u, "");
            if (trimmed.length !== line.text.length) {
                changes.push({
                    from: line.from + trimmed.length,
                    to: line.to,
                    insert: ""
                });
            }
        }

        if (changes.length) {
            view.dispatch({ changes, userEvent: "trim.trailing" });
        }
        return true;
    }

    #registerWorkflowCommands() {
        const addCmd = (name, description, bindKey, exec) => {
            try {
                commandsApi?.removeCommand?.(name);
            } catch (_) {}
            commandsApi?.addCommand?.({ name, description, bindKey, exec });
            this.#registeredCommands.push(name);
        };

        addCmd(trimCommand, "X++: Trim trailing whitespace", null, () => this.#trimDoc());

        addCmd(
            diagnosticsCommand,
            "X++: Collect & Save Runtime Diagnostics",
            null,
            async () => {
                const diagnostic = this.#collectDiagnostics();
                await this.#saveDiagnostics(diagnostic);
                console.log("[X++] Runtime diagnostic:\n" + diagnostic);
                return true;
            }
        );

        addCmd(
            "xpp.duplicateLine",
            "X++: Duplicate Line",
            { win: "Ctrl-Shift-D", linux: "Ctrl-Shift-D" },
            () => {
                const view = this.#getActiveView();
                if (!view) return false;

                const { state } = view;
                const main = state.selection.main;
                const line = state.doc.lineAt(main.head);

                view.dispatch({
                    changes: { from: line.to, insert: "\n" + line.text },
                    selection: {
                        anchor: line.to + 1 + (main.head - line.from)
                    },
                    userEvent: "input.duplicate"
                });
                return true;
            }
        );

        const moveLine = dir => () => {
            const view = this.#getActiveView();
            if (!view) return false;

            const { state } = view;
            const { doc } = state;
            const main = state.selection.main;
            const startLine = doc.lineAt(Math.min(main.anchor, main.head));
            const endLine = doc.lineAt(Math.max(main.anchor, main.head));

            if (dir < 0 && startLine.number === 1) return false;
            if (dir > 0 && endLine.number === doc.lines) return false;

            const block = state.sliceDoc(startLine.from, endLine.to);

            if (dir < 0) {
                const prev = doc.line(startLine.number - 1);
                const delta = prev.length + 1;
                view.dispatch({
                    changes: [
                        {
                            from: prev.from,
                            to: endLine.to,
                            insert: block + "\n" + prev.text
                        }
                    ],
                    selection: {
                        anchor: main.anchor - delta,
                        head: main.head - delta
                    },
                    userEvent: "move.line.up"
                });
            } else {
                const next = doc.line(endLine.number + 1);
                const delta = next.length + 1;
                view.dispatch({
                    changes: [
                        {
                            from: startLine.from,
                            to: next.to,
                            insert: next.text + "\n" + block
                        }
                    ],
                    selection: {
                        anchor: main.anchor + delta,
                        head: main.head + delta
                    },
                    userEvent: "move.line.down"
                });
            }
            return true;
        };

        addCmd("xpp.moveLineUp", "X++: Move Line Up", { win: "Alt-Up", linux: "Alt-Up" }, moveLine(-1));
        addCmd("xpp.moveLineDown", "X++: Move Line Down", { win: "Alt-Down", linux: "Alt-Down" }, moveLine(1));

        addCmd("xpp.smartBackspace", "X++: Smart Backspace", null, () => {
            const view = this.#getActiveView();
            if (!view) return false;

            const { state } = view;
            const sel = state.selection.main;
            if (!sel.empty) return false;

            const line = state.doc.lineAt(sel.head);
            const prefix = line.text.slice(0, sel.head - line.from);
            if (!prefix.length || /[^\t ]/.test(prefix)) return false;

            const step = Math.max(1, Number(this.#workflowSettings.tabSize) || 4);
            const removeLen = prefix.endsWith("\t")
                ? 1
                : Math.min(prefix.length, prefix.length % step || step);

            view.dispatch({
                changes: { from: sel.head - removeLen, to: sel.head, insert: "" },
                userEvent: "delete.smart"
            });
            return true;
        });

        for (const [id, label, open, close] of [
            ["xpp.surroundParen", "X++: Surround ()", "(", ")"],
            ["xpp.surroundBracket", "X++: Surround []", "[", "]"],
            ["xpp.surroundBrace", "X++: Surround {}", "{", "}"],
            ["xpp.surroundQuote", 'X++: Surround ""', '"', '"'],
            ["xpp.surroundSingleQuote", "X++: Surround ''", "'", "'"]
        ]) {
            addCmd(id, label, null, () => this.#surroundWith(open, close));
        }

        if (this.#workflowSettings.autoSurround) {
            this.#ensureSelectionMenu();
        }

        if (!this.#saveFileHandler) {
            this.#saveFileHandler = file => {
                if (!this.#workflowSettings.trimOnSave) return;
                if (file && !isXppFile(file)) return;
                this.#trimDoc();
            };
            editorManager?.on?.("save-file", this.#saveFileHandler);
        }
    }

    // ==================================================
    // CONSOLE INITIALIZATION (CLEAN LINUX SHELL)
    // ==================================================

    #initializeConsole() {
        const createPage = acode.require("page");
        const actionStack = acode.require("actionStack");

        if (typeof createPage !== "function") {
            throw new Error("Acode Page Component unavailable.");
        }

        if (typeof actionStack?.push !== "function") {
            throw new Error("Acode ActionStack unavailable.");
        }

        if (typeof app === "undefined" || typeof app.append !== "function") {
            throw new Error("Acode app container unavailable.");
        }

        const output = document.createElement("div");
        output.className = "xpp-console-output";

        const wrapButton = document.createElement("span");
        wrapButton.className = "icon xpp-console-wrap";
        wrapButton.setAttribute("role", "button");
        wrapButton.setAttribute("aria-label", "Wrap");
        wrapButton.innerHTML =
            '<svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor">' +
            '<path d="M4 19h6v-2H4v2zM20 5H4v2h16V5zm-3 6H4v2h13.25c1.1 0 2 .9 2 2s-.9 2-2 2H15v-2l-3 3 3 3v-2h2c2.21 0 4-1.79 4-4s-1.79-4-4-4z"/>' +
            "</svg>";
        wrapButton.addEventListener("click", () => {
            output.classList.toggle("no-wrap");
        });

        const page = createPage("X++", { tail: wrapButton });

        const style = document.createElement("link");
        style.rel = "stylesheet";
        style.type = "text/css";
        style.href = new URL(
            "runner/console.css",
            this.#pluginBaseUrl.replace(/\/?$/, "/")
        ).href;

        document.head.appendChild(style);
        this.#consoleStyleLink = style;

        const root = document.createElement("div");
        root.className = "xpp-console";
        root.append(output);
        page.appendBody(root);

        const originalHide = page.hide.bind(page);

        page.hide = () => {
            this.#cancelInput?.();
            originalHide();
            this.#consolePageShown = false;
        };

        page.show = () => {
            if (this.#consolePageShown) return;

            actionStack.remove("com.xztz.xplus.console");
            actionStack.push({
                id: "com.xztz.xplus.console",
                action: () => page.hide()
            });

            app.append(page);
            this.#consolePageShown = true;
        };

        this.#consolePage = page;
        this.#consoleOutput = output;
    }

    #showConsole() {
        if (!this.#consolePage) {
            throw new Error("X++ Console not initialized.");
        }
        this.#consolePage.show();
    }

    #appendConsole(type, value) {
        if (!this.#consoleOutput) {
            console.error("X++: Console unavailable:", value);
            return;
        }

        const message = String(value);
        const row = document.createElement("div");
        row.className = "xpp-console-row";

        const marker = document.createElement("span");
        marker.className = "xpp-console-marker";

        const content = document.createElement("span");
        content.className = "xpp-console-message";

        const normalizedType = ["stdout", "stderr", "error", "stdin"].includes(type)
            ? type
            : "stdout";

        row.classList.add(normalizedType);
        marker.textContent = normalizedType === "stdin" ? "<<" : ">>";
        content.textContent = message;

        row.append(marker, content);
        this.#consoleOutput.appendChild(row);
        this.#consoleOutput.scrollTop = this.#consoleOutput.scrollHeight;
    }

    #createInputRow() {
        const row = document.createElement("div");
        row.className = "xpp-console-row stdin";

        const marker = document.createElement("span");
        marker.className = "xpp-console-marker";
        marker.textContent = "<<";

        const reset = "all:unset !important;box-sizing:border-box !important;";

        const form = document.createElement("form");
        form.className = "xpp-console-message";
        form.style.cssText = reset + "display:flex !important;flex:1 !important;min-width:0 !important;";

        const field = document.createElement("input");
        field.type = "text";
        field.autocomplete = "off";
        field.spellcheck = false;
        field.setAttribute("autocapitalize", "off");
        field.setAttribute("autocorrect", "off");
        field.setAttribute("enterkeyhint", "send");
        field.style.cssText = reset +
            "flex:1 !important;min-width:0 !important;" +
            "font:inherit !important;line-height:inherit !important;" +
            "color:inherit !important;caret-color:#6EE7B7 !important;" +
            "cursor:text !important;" +
            "-webkit-user-select:text !important;user-select:text !important;";

        form.append(field);
        row.append(marker, form);
        row.addEventListener("click", () => field.focus());

        return { row, form, field };
    }

    #openIdleInput() {
        if (!this.#consoleOutput || !this.#consolePageShown) return;

        const { row, form, field } = this.#createInputRow();
        field.style.setProperty("color", "transparent", "important");
        field.style.setProperty("-webkit-text-fill-color", "transparent", "important");
        field.addEventListener("input", () => {
            field.value = "";
        });

        form.addEventListener("submit", event => {
            event.preventDefault();
            form.replaceChildren();
            this.#openIdleInput();
        });

        this.#cancelInput = () => {
            this.#cancelInput = null;
            form.replaceChildren();
        };

        this.#consoleOutput.appendChild(row);
        field.focus();
        row.scrollIntoView({ block: "nearest" });
    }

    #readConsoleInput(prompt) {
        return new Promise(resolve => {
            if (!this.#consoleOutput || !this.#consolePageShown) {
                resolve(null);
                return;
            }

            const { row, form, field } = this.#createInputRow();

            const finish = value => {
                this.#cancelInput = null;
                row.remove();
                resolve(value);
            };

            form.addEventListener("submit", event => {
                event.preventDefault();
                const value = field.value;
                finish(value);
                this.#appendConsole("stdin", value);
            });

            if (prompt) this.#appendConsole("stdout", prompt);
            this.#consoleOutput.appendChild(row);
            this.#cancelInput = () => finish(null);

            field.focus();
            row.scrollIntoView({ block: "nearest" });
        });
    }

    // ==================================================
    // X++ EXECUTION
    // ==================================================

    async #executeXppFile(file) {
        if (!this.#runEnabled || !isXppFile(file)) return;

        if (this.#runInProgress) {
            this.#showConsole();
            this.#appendConsole("error", "runner is already executing");
            return;
        }

        this.#runInProgress = true;

        try {
            this.#cancelInput?.();
            document.activeElement?.blur?.();
            this.#showConsole();
            this.#consoleOutput?.replaceChildren();

            const activeFile = editorManager.activeFile || file;
            if (!isXppFile(activeFile)) {
                throw new Error("Active file is not an X++ file.");
            }

            const editor = editorManager.editor;
            let source = null;

            if (typeof editor?.getValue === "function") {
                source = editor.getValue();
            } else if (typeof editor?.state?.doc?.toString === "function") {
                source = editor.state.doc.toString();
            }

            if (typeof source !== "string") {
                throw new Error("Unable to read active editor source.");
            }

            if (!this.#runtime) {
                const pluginBase = this.#pluginBaseUrl.replace(/\/?$/, "/");
                const workerUrl = new URL("runner/worker.js", pluginBase).href;
                this.#runtime = new XppRuntime(workerUrl);
            }

            let shownLines = 0;
            let skipLines = 0;

            const { keepOpen } = await this.#runtime.run(source, {
                onRestart: () => {
                    skipLines = shownLines;
                },
                onInput: async prompt => {
                    const value = await this.#readConsoleInput(prompt);
                    if (value !== null) shownLines += prompt ? 2 : 1;
                    return value;
                },
                onOutput: (type, line) => {
                    if (skipLines > 0) {
                        skipLines--;
                        return;
                    }
                    shownLines++;
                    this.#appendConsole(type, line);
                }
            });

            if (keepOpen) this.#openIdleInput();
            else document.activeElement?.blur?.();
        } catch (error) {
            console.error("X++: RUNNER ERROR:", error);
            this.#showConsole();
            const msg = error?.message || String(error);
            this.#appendConsole(
                "error",
                /^x\+\+\s*error\s*:/i.test(msg) ? msg : "runner error: " + msg
            );
        } finally {
            this.#runInProgress = false;
        }
    }

    // ==================================================
    // NATIVE RUN REGISTRATION
    // ==================================================

    async #registerRunFile(file) {
        if (!isXppFile(file)) return false;
        if (this.#runRegisteredFiles.has(file)) return true;
        if (this.#runRegistrationPending.has(file)) return false;

        this.#runRegistrationPending.add(file);

        try {
            if (!this.#runCanRunHandlers.has(file)) {
                const canRunHandler = event => {
                    if (!this.#runEnabled || !isXppFile(file)) return;
                    event.preventDefault();
                    void file.writeCanRun(() => this.#runEnabled && isXppFile(file));
                };

                file.on("canrun", canRunHandler);
                this.#runCanRunHandlers.set(file, canRunHandler);
            }

            if (!this.#runExecutionHandlers.has(file)) {
                const runHandler = event => {
                    event.preventDefault();
                    void this.#executeXppFile(file);
                };

                file.on("run", runHandler);
                this.#runExecutionHandlers.set(file, runHandler);
            }

            await file.writeCanRun(() => this.#runEnabled && isXppFile(file));
            const canRun = await file.canRun();

            if (canRun) {
                this.#runRegisteredFiles.add(file);
            }

            return canRun;
        } catch (error) {
            console.error("X++: RUN REGISTRATION ERROR:", file.filename, error);
            return false;
        } finally {
            this.#runRegistrationPending.delete(file);
        }
    }

    // ==================================================
    // CODEMIRROR
    // ==================================================

    #initializeCodeMirror(report) {
        try {
            if (editorManager?.isCodeMirror === false) {
                report.push("CODEMIRROR: SKIPPED (LEGACY MODE)");
                return false;
            }

            this.#languages = acode.require("editorLanguages");

            if (!this.#languages?.register) {
                this.#languages = null;
                report.push("CODEMIRROR: UNAVAILABLE");
                return false;
            }

            this.#languages.register(
                xppLanguageName,
                ["xo"],
                "X++",
                () => createXppExtension()
            );

            this.#registerWorkflowCommands();
            this.#installCodeMirrorWorkflow();

            report.push("CODEMIRROR: PASS");
            report.push("WORKFLOW COMMANDS: REGISTERED");
            report.push("AUTOCOMPLETION: REGISTERED");
            report.push("AUTO PAIRING: REGISTERED");

            return true;
        } catch (error) {
            this.#languages = null;
            report.push("CODEMIRROR: FAIL");
            report.push(String(error));
            return false;
        }
    }

    // ==================================================
    // ACE FALLBACK
    // ==================================================

    #initializeAce(report) {
        try {
            if (!window.ace) return;

            require("./mode-xpp.js");
            this.#modes = acode.require("aceModes");
            if (!this.#modes?.addMode) return;

            this.#modes.addMode(xppLanguageName, "xo", "X++");

            for (const file of editorManager.files || []) {
                if (isXppFile(file)) {
                    file.session?.setMode?.("ace/mode/xpp");
                }
            }

            if (isXppFile(editorManager.activeFile)) {
                editorManager.activeFile.session?.setMode?.("ace/mode/xpp");
            }

            const editor = editorManager.editor;

            if (editor) {
                const aceCompleter = {
                    getCompletions(editor, session, pos, prefix, callback) {
                        const needle = String(prefix || "").toLowerCase();
                        const lineBefore = session.getLine(pos.row).slice(0, pos.column);
                        const moduleContext = /@?bring\s+core\s*<\s*[_A-Za-z0-9]*$/i.test(lineBefore);
                        const normalize = value => String(value || "").toLowerCase().replace(/^_/, "");

                        const source = moduleContext
                            ? aceSnippets.filter(item => item.label.startsWith("bring "))
                            : aceSnippets.filter(item => !item.label.startsWith("bring "));

                        const matches = source
                            .filter(item => {
                                const label = normalize(item.label);
                                const search = normalize(needle);
                                return !search || label.startsWith(search);
                            })
                            .map(item => ({
                                caption: item.label,
                                value: item.insert,
                                meta: "X++",
                                score: 1000,
                                xppCursor: item.cursor
                            }));

                        callback(null, matches);
                    },

                    insertMatch(editor, data) {
                        const range = editor.getSelectionRange();
                        const session = editor.session;
                        const line = session.getLine(range.start.row);

                        let value = data.value;
                        if (line[range.start.column] === "@" && value.startsWith("bring")) {
                            value = "@" + value;
                        }

                        const startIndex = session.doc.positionToIndex(range.start);
                        session.replace(range, value);

                        const cursorIndex = startIndex + Math.min(data.xppCursor ?? value.length, value.length);
                        editor.moveCursorToPosition(session.doc.indexToPosition(cursorIndex));
                    }
                };

                editor.completers = [
                    ...(editor.completers || []).filter(item => !item.__xppCompleter),
                    Object.assign(aceCompleter, { __xppCompleter: true })
                ];

                editor.setOptions({
                    enableBasicAutocompletion: true,
                    enableLiveAutocompletion: true,
                    behavioursEnabled: true,
                    wrapBehavioursEnabled: true,
                    tabSize: this.#workflowSettings.tabSize,
                    useSoftTabs: true
                });

                this.#installAceEnterSplit(editor);

                report.push("ACE AUTOCOMPLETION: ENABLED");
            }

            this.#aceLoaded = true;
            report.push("ACE MODE: PASS");
        } catch (error) {
            report.push("ACE MODE: FAIL");
            report.push(String(error));
        }
    }

    // ==================================================
    // FILE EXTENSION ICON
    // ==================================================

    #initializeIcon(baseUrl) {
        const base = String(baseUrl || "").replace(/\/?$/, "/");

        this.#iconStyle = document.createElement("style");
        this.#iconStyle.textContent = `
        .ace_xpp_at { color: #C4B5FD; font-weight: bold; }
        .ace_xpp_bring { color: #C4B5FD; font-weight: bold; }
        .ace_xpp_vault { color: #A78BFA; font-weight: bold; }
        .ace_xpp_immutable { color: #FF7A90; font-weight: bold; }
        .ace_xpp_core { color: #A78BFA; font-weight: bold; }
        .ace_xpp_keyword { color: #C4B5FD; font-weight: bold; }
        .ace_xpp_execute { color: #C4B5FD; font-weight: bold; }
        .ace_xpp_return { color: #C4B5FD; font-weight: bold; }
        .ace_xpp_module { color: #A78BFA; font-weight: bold; }
        .ace_xpp_type { color: #56D4E8; }
        .ace_xpp_constant { color: #56D4E8; }
        .ace_xpp_function { color: #FF7A90; font-weight: bold; }
        .ace_xpp_number { color: #FFCA7A; }
        .ace_xpp_declaration { color: #E6E8F0; }
        .ace_xpp_identifier { color: #E6E8F0; }
        .ace_xpp_variable { color: #E6E8F0; }
        .ace_xpp_operator { color: #8E95A8; }
        .ace_xpp_punctuation { color: #8E95A8; }
        .ace_xpp_string { color: #6EE7B7; }
        .ace_xpp_escape { color: #FFCA7A; }
        .ace_xpp_comment { color: #6B7084; font-style: italic; }

        .file_type_xo::before {
            content: "";
            display: inline-block;
            background: url("${base}xpp-icon-ext.png") no-repeat center / contain;
            height: 1em;
            width: 1em;
        }
        `;

        document.head.appendChild(this.#iconStyle);
    }

    // ==================================================
    // RUNTIME DIAGNOSTICS (ON-DEMAND COMMAND)
    // ==================================================

    #collectDiagnostics() {
        const runtime = {};
        const probe = (name, fn) => {
            try {
                const value = fn();
                runtime[name] = value === undefined ? "undefined" : String(value);
            } catch (error) {
                runtime[name] = "ERROR: " + String(error);
            }
        };

        const active = editorManager?.activeFile;
        let acodex = null;

        try {
            acodex = acode.require("acodex");
        } catch (error) {
            runtime.acodexLoad = "ERROR: " + String(error);
        }

        probe("acodeVersion", () => acode?.version ?? "unknown");
        probe("isCodeMirror", () => editorManager?.isCodeMirror);
        probe("ace", () => typeof window.ace);
        probe("editor", () => typeof editorManager?.editor);
        probe("acodex", () => typeof acodex);
        probe("activeFile", () => active?.filename || active?.name || "none");

        return [
            "X++ ACODE RUNTIME CHECK",
            "=======================",
            ...Object.entries(runtime).map(([k, v]) => `${k}: ${v}`)
        ].join("\n");
    }

    async #saveDiagnostics(diagnostic) {
        try {
            const fs = acode.require("fs");
            if (typeof fs !== "function") throw new Error("Acode fs API unavailable.");

            const directory = await fs(
                "file:///storage/emulated/0/X++/XPLUS-ACODE-OFFICIAL-BASE"
            );
            if (typeof directory?.createFile !== "function") {
                throw new Error("Directory createFile API unavailable.");
            }

            await directory.createFile("XPP-NATIVE-RUN-API-RESULT.txt", diagnostic);
            console.log("[X++] Diagnostic file written.");
        } catch (error) {
            console.error("[X++] Diagnostic save failed:", error);
        }
    }

    // ==================================================
    // PLUGIN INITIALIZATION
    // ==================================================

    async init(baseUrl) {
        this.#pluginBaseUrl = String(baseUrl);

        const saved = settingsApi?.value?.[plugin.id];
        if (saved) {
            this.applyWorkflowSettings(saved);
        }

        const report = [];

        try {
            this.#initializeConsole();
            report.push("CONSOLE: PASS");
        } catch (error) {
            report.push("CONSOLE: FAIL");
            report.push(String(error));
        }

        const codeMirrorAvailable = this.#initializeCodeMirror(report);
        if (!codeMirrorAvailable) {
            this.#initializeAce(report);
        }

        try {
            this.#initializeIcon(baseUrl);
            report.push("FILE ICON: PASS");
        } catch (error) {
            report.push("FILE ICON: FAIL");
            report.push(String(error));
        }

        try {
            this.#runEnabled = true;
            this.#runRegisteredFiles = new WeakSet();
            this.#runRegistrationPending = new WeakSet();

            this.#runLifecycleHandler = file => {
                void this.#registerRunFile(file);
                if (this.#languages?.register) {
                    this.#installCodeMirrorWorkflow();
                } else if (this.#aceLoaded && editorManager?.editor) {
                    this.#installAceEnterSplit(editorManager.editor);
                }
            };

            for (const event of ["file-loaded", "new-file", "switch-file"]) {
                editorManager.on(event, this.#runLifecycleHandler);
            }

            const files = new Set([
                ...(editorManager.files || []),
                ...(editorManager.activeFile ? [editorManager.activeFile] : [])
            ]);

            for (const file of files) {
                await this.#registerRunFile(file);
            }

            report.push("XPP RUN LIFECYCLE: REGISTERED");
        } catch (error) {
            report.push("XPP RUN LIFECYCLE ERROR: " + String(error));
        }

        console.log("[X++]\n" + report.join("\n"));

        try {
            acode.pushNotification("X++ Support", "xzsilent w/ZyncXLabs", {
                type: "success",
                autoClose: true
            });
        } catch (error) {
            console.error("[X++] Notification error:", error);
        }
    }

    // ==================================================
    // PLUGIN DESTRUCTION
    // ==================================================

    async destroy() {
        this.#runEnabled = false;
        this.#runEditorCleanups();

        if (this.#saveFileHandler) {
            try {
                editorManager?.off?.("save-file", this.#saveFileHandler);
            } catch (_) {}
            this.#saveFileHandler = null;
        }

        this.#removeSelectionMenu();

        while (this.#registeredCommands.length) {
            const cmd = this.#registeredCommands.pop();
            try {
                commandsApi?.removeCommand?.(cmd);
            } catch (_) {}
        }

        try {
            this.#runtime?.dispose();
        } catch (error) {
            console.warn("[X++] Runtime cleanup:", error);
        }
        this.#runtime = null;
        this.#pluginBaseUrl = null;

        try {
            this.#consolePage?.hide();
            acode.require("actionStack")?.remove("com.xztz.xplus.console");
        } catch (error) {
            console.warn("[X++] Console cleanup:", error);
        }

        this.#consoleStyleLink?.remove();
        this.#consoleStyleLink = null;
        this.#consolePage = null;
        this.#consoleOutput = null;
        this.#consoleStatus = null;
        this.#consoleProgress = null;
        this.#consolePageShown = false;

        const openFiles = new Set([
            ...(editorManager.files || []),
            ...(editorManager.activeFile ? [editorManager.activeFile] : [])
        ]);

        for (const file of openFiles) {
            const canRunHandler = this.#runCanRunHandlers.get(file);
            if (canRunHandler) {
                try { file.off("canrun", canRunHandler); } catch (_) {}
            }
            const runHandler = this.#runExecutionHandlers.get(file);
            if (runHandler) {
                try { file.off("run", runHandler); } catch (_) {}
            }
        }

        this.#runExecutionHandlers = new WeakMap();
        this.#runCanRunHandlers = new WeakMap();

        if (this.#runLifecycleHandler) {
            for (const event of ["file-loaded", "new-file", "switch-file"]) {
                try {
                    editorManager.off(event, this.#runLifecycleHandler);
                } catch (_) {}
            }
            this.#runLifecycleHandler = null;
        }

        this.#runRegisteredFiles = new WeakSet();
        this.#runRegistrationPending = new WeakSet();

        try {
            commandsApi?.removeCommand?.(trimCommand);
        } catch (_) {}

        try {
            if (this.#languages?.unregister) {
                this.#languages.unregister(xppLanguageName);
            }
        } catch (error) {
            console.error("[X++] CodeMirror cleanup:", error);
        }

        if (this.#aceLoaded) {
            try {
                for (const file of editorManager.files || []) {
                    if (isXppFile(file)) {
                        file.session?.setMode?.("ace/mode/text");
                    }
                }
                this.#modes?.removeMode?.(xppLanguageName);
            } catch (error) {
                console.error("[X++] ACE cleanup:", error);
            }
        }

        this.#iconStyle?.remove();
        this.#languages = null;
        this.#modes = null;
        this.#iconStyle = null;
        this.#aceLoaded = false;

        console.log("[X++] Plugin destroyed.");
    }
}

if (window.acode) {
    const xppPlugin = new XppPlugin();

    acode.setPluginInit(
        plugin.id,
        baseUrl => xppPlugin.init(baseUrl),
        {
            list: [
                { key: "autoSurround", text: "Auto Surround (Selection Menu)", checkbox: true },
                { key: "autoPairEnter", text: "Auto Split Block on Enter & Dedent", checkbox: true },
                { key: "trimOnSave", text: "Trim Trailing Whitespace on Save (.xo)", checkbox: true },
                {
                    key: "tabSize",
                    text: "Smart Backspace Tab Size",
                    value: settingsApi?.value?.[plugin.id]?.tabSize ?? 4,
                    prompt: "Tab size (2 or 4)",
                    promptType: "number"
                }
            ],
            cb: (key, value) => {
                const current = settingsApi?.value?.[plugin.id] || {};
                const next = {
                    ...current,
                    [key]: key === "tabSize" ? Math.max(1, Number(value) || 4) : Boolean(value)
                };
                settingsApi?.update?.({ [plugin.id]: next }, false);
                xppPlugin.applyWorkflowSettings(next);
            }
        }
    );

    acode.setPluginUnmount(
        plugin.id,
        () => xppPlugin.destroy()
    );
}
