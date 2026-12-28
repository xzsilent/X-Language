let busy = false;

// Satu run = satu instance WASM. Input diambil dari daftar "inputs".
// Kalau daftarnya habis, worker minta satu input lagi lalu program diulang.
self.onmessage = async event => {
    const message = event.data || {};
    if (message.type !== "run") return;

    const { id, source, inputs = [] } = message;
    const send = (type, value = {}) => self.postMessage({ type, id, ...value });

    if (busy) {
        send("fatal", { message: "Runner sedang menjalankan program lain." });
        return;
    }
    if (typeof source !== "string") {
        send("fatal", { message: "Source X++ harus berupa string." });
        return;
    }

    busy = true;

    let needPrompt = null;
    let inputIndex = 0;
    let queue = [];
    let lineEnded = false;
    let keepOpen = false;

    const sendLine = (type, line) => {
        // Tanda dari compiler, bukan output program.
        if (type === "stderr" && line === "\x1eXPP_OPEN") keepOpen = true;
        else send(type, { line });
    };

    const createStream = type => {
        const decoder = new TextDecoder();
        let bytes = [];
        const takeText = () => {
            const text = decoder.decode(new Uint8Array(bytes));
            bytes = [];
            return text;
        };
        return {
            write(code) {
                if (code === null || code === 10) {
                    if (needPrompt === null) sendLine(type, takeText());
                } else {
                    bytes.push(code & 255);
                }
            },
            takeText,
            flush() {
                if (bytes.length && needPrompt === null) sendLine(type, takeText());
            }
        };
    };

    const stdout = createStream("stdout");
    const stderr = createStream("stderr");

    const readByte = () => {
        if (queue.length) {
            const byte = queue.shift();
            lineEnded = queue.length === 0;
            return byte;
        }
        // Akhiri read() setelah satu baris.
        if (lineEnded) {
            lineEnded = false;
            return null;
        }
        if (inputIndex < inputs.length) {
            const value = String(inputs[inputIndex++]);
            const prompt = stdout.takeText();
            if (prompt) send("stdout", { line: prompt });
            send("stdin", { line: value });
            queue = [...new TextEncoder().encode(value + "\n")];
            return readByte();
        }
        if (needPrompt === null) needPrompt = stdout.takeText();
        return null;
    };

    try {
        send("status", { status: "loading" });
        send("started");

        const { default: createXppModule } = await import("../lib/xpp.js");

        const module = await createXppModule({
            locateFile(path) {
                return new URL(`../lib/${path}`, import.meta.url).href;
            },
            stdin: readByte,
            stdout: code => stdout.write(code),
            stderr: code => stderr.write(code)
        });

        send("status", { status: "running" });
        module.FS.writeFile("/program.xo", source);

        let exitCode = 0;
        try {
            exitCode = module.callMain(["/program.xo"]) ?? 0;
        } catch (error) {
            if (error?.name !== "ExitStatus") throw error;
            exitCode = error.status ?? 0;
        }

        stdout.flush();
        stderr.flush();

        if (needPrompt !== null) send("needinput", { prompt: needPrompt });
        else send("complete", { exitCode, keepOpen });
    } catch (error) {
        send("fatal", {
            message: error?.message || String(error),
            stack: error?.stack || ""
        });
    } finally {
        busy = false;
    }
};
