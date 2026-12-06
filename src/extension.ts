
import * as vscode from 'vscode';
import * as http from 'http';
import * as path from 'path';
import { spawn, ChildProcess } from 'child_process';
import { showPrintDialog } from './ui/printDialog';

interface PrintJob {
    id: string;
    status: string;
    error?: {
        code: string;
        message: string;
    };
}

interface PrinterResponse {
    printers: {
        name: string;
    }[];
}

interface RuntimeResponse {
    status: string;
    progress: {
        stage: string;
        percent: number | null;
        artifact?: string;
    };
}

class EngineController {
    private child: ChildProcess | undefined;
    private baseUrl: string | undefined;
    private startPromise: Promise<void> | undefined;
    private stopping = false;

    constructor(
        private readonly extensionPath: string,
        private readonly runtimePath: string,
        private readonly output: vscode.OutputChannel
    ) { }

    async start(): Promise<void> {
        if (this.baseUrl) {
            return;
        }

        if (this.startPromise) {
            return this.startPromise;
        }

        this.startPromise = this.launch().finally(() => {
            this.startPromise = undefined;
        });

        return this.startPromise;
    }

    private launch(): Promise<void> {
        return new Promise((resolve, reject) => {
            const enginePath = path.join(
                this.extensionPath,
                'out',
                'engine.js'
            );

            this.output.appendLine('Starting TypeWriter Print Engine...');
            this.output.appendLine(
                `Runtime directory: ${this.runtimePath}`
            );

            const child = spawn(process.execPath, [enginePath], {
                cwd: this.extensionPath,
                windowsHide: true,
                env: {
                    ...process.env,
                    ELECTRON_RUN_AS_NODE: '1',
                    TYPEWRITER_PRINT_PORT: '0',
                    TYPEWRITER_RUNTIME_PATH: this.runtimePath
                },
                stdio: ['ignore', 'pipe', 'pipe']
            });

            this.child = child;

            let settled = false;
            let stdoutBuffer = '';

            const timeout = setTimeout(() => {
                if (settled) {
                    return;
                }

                settled = true;
                child.kill();
                reject(new Error('Engine startup timed out.'));
            }, 15000);

            const finish = (error?: Error): void => {
                if (settled) {
                    return;
                }

                settled = true;
                clearTimeout(timeout);

                if (error) {
                    reject(error);
                } else {
                    resolve();
                }
            };

            child.stdout?.on('data', (data: Buffer) => {
                stdoutBuffer += data.toString('utf8');

                const lines = stdoutBuffer.split(/[\r\n]+/);
                stdoutBuffer = lines.pop() ?? '';

                for (const line of lines) {
                    this.output.appendLine(`[Engine] ${line}`);

                    const match = line.match(/http:\/\/127\.0\.0\.1:(\d+)/);

                    if (match && !this.baseUrl) {
                        this.baseUrl = `http://127.0.0.1:${match[1]}`;
                        finish();
                    }
                }
            });

            child.stderr?.on('data', (data: Buffer) => {
                this.output.append(
                    `[Engine error] ${data.toString('utf8')}`
                );
            });

            child.once('error', error => finish(error));

            child.once('exit', (code, signal) => {
                if (this.child === child) {
                    this.child = undefined;
                    this.baseUrl = undefined;
                }

                if (!settled) {
                    finish(
                        new Error(
                            `Engine exited during startup. Code: ${code}, signal: ${signal}`
                        )
                    );
                    return;
                }

                if (!this.stopping) {
                    this.output.appendLine(
                        `Engine stopped unexpectedly. Code: ${code}, signal: ${signal}`
                    );
                }
            });
        });
    }

    async request<T>(
        method: string,
        pathname: string,
        body?: unknown,
        timeoutMs = 15000
    ): Promise<T> {
        await this.start();

        if (!this.baseUrl) {
            throw new Error('Print Engine is not running.');
        }

        const url = new URL(pathname, this.baseUrl);
        const payload = body === undefined ? undefined : JSON.stringify(body);

        return new Promise<T>((resolve, reject) => {
            const req = http.request(
                {
                    hostname: url.hostname,
                    port: Number(url.port),
                    path: url.pathname,
                    method,
                    headers: payload
                        ? {
                            'Content-Type': 'application/json',
                            'Content-Length': Buffer.byteLength(payload)
                        }
                        : undefined
                },
                response => {
                    const chunks: Buffer[] = [];

                    response.on('data', chunk => {
                        chunks.push(Buffer.from(chunk));
                    });

                    response.on('end', () => {
                        const responseText = Buffer.concat(chunks).toString('utf8');

                        let result: unknown;

                        try {
                            result = JSON.parse(responseText);
                        } catch {
                            reject(new Error('Invalid response from Print Engine.'));
                            return;
                        }

                        const statusCode = response.statusCode ?? 500;

                        if (statusCode < 200 || statusCode >= 300) {
                            const error = result as { error?: string };

                            reject(
                                new Error(error.error ?? `HTTP ${statusCode}`)
                            );
                            return;
                        }

                        resolve(result as T);
                    });
                }
            );

            req.setTimeout(timeoutMs, () => {
                req.destroy(new Error('Print Engine request timed out.'));
            });

            req.once('error', reject);

            if (payload) {
                req.write(payload);
            }

            req.end();
        });
    }

    async waitForStatus(
        jobId: string,
        expected: string[],
        timeoutMs: number
    ): Promise<PrintJob> {
        const deadline = Date.now() + timeoutMs;

        while (Date.now() < deadline) {
            const job = await this.request<PrintJob>(
                'GET',
                `/api/v1/jobs/${encodeURIComponent(jobId)}`
            );

            if (expected.includes(job.status)) {
                return job;
            }

            if (job.status === 'failed') {
                throw new Error(job.error?.message ?? 'Print job failed.');
            }

            if (job.status === 'cancelled') {
                return job;
            }

            await new Promise(resolve => setTimeout(resolve, 250));
        }

        throw new Error('Print job timed out.');
    }

    async stop(): Promise<void> {
        this.stopping = true;
        this.baseUrl = undefined;

        const child = this.child;
        this.child = undefined;

        if (child && child.exitCode === null) {
            child.kill();
        }
    }
}

let engine: EngineController | undefined;

function getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}


async function installChromium(
    output: vscode.OutputChannel
): Promise<void> {
    if (!engine) {
        throw new Error('Print Engine is not initialized.');
    }

    await vscode.window.withProgress(
        {
            location: vscode.ProgressLocation.Notification,
            title: 'TypeWriter Print: Chromium Install',
            cancellable: false
        },
        async progress => {
            let finished = false;
            let progressArtifact: string | undefined;
            let reportedPercent = 0;

            const installRequest = engine!.request<{
                status: string;
                executablePath: string;
            }>(
                'POST',
                '/api/v1/runtime/chromium',
                undefined,
                10 * 60 * 1000
            ).finally(() => {
                finished = true;
            });

            let lastMessage = '';

            while (!finished) {
                try {
                    const runtime = await engine!.request<RuntimeResponse>(
                        'GET',
                        '/api/v1/runtime/chromium'
                    );

                    const current = runtime.progress;

                    const message = current.percent !== null
                        ? `${current.artifact ?? current.stage}: ${current.percent}%`
                        : current.stage;

                    if (message !== lastMessage) {
                        let increment = 0;

                        if (current.percent !== null) {
                            if (!progressArtifact) {
                                progressArtifact = current.artifact ?? current.stage;
                            }

                            // Индикатор VS Code монотонный.
                            // Считаем прогресс основного загружаемого файла.
                            if (
                                (current.artifact ?? current.stage) === progressArtifact &&
                                current.percent > reportedPercent
                            ) {
                                increment = current.percent - reportedPercent;
                                reportedPercent = current.percent;
                            }
                        }

                        progress.report({
                            message,
                            ...(increment > 0 ? { increment } : {})
                        });

                        lastMessage = message;
                    }
                } catch (error) {
                    output.appendLine(
                        `Chromium progress check: ${error instanceof Error ? error.message : String(error)
                        }`
                    );
                }

                await new Promise(resolve => setTimeout(resolve, 200));
            }

            await installRequest;

            // Завершаем индикатор после проверки и установки зависимостей.
            if (reportedPercent < 100) {
                progress.report({
                    increment: 100 - reportedPercent,
                    message: 'Chromium installed'
                });
            } else {
                progress.report({
                    message: 'Chromium installed'
                });
            }
        }
    );

    vscode.window.showInformationMessage(
        'TypeWriter Print: Chromium is installed.'
    );
}


async function removeChromium(): Promise<void> {
    if (!engine) {
        throw new Error('Print Engine is not initialized.');
    }

    await vscode.window.withProgress(
        {
            location: vscode.ProgressLocation.Notification,
            title: 'TypeWriter Print: Chromium Remove',
            cancellable: false
        },
        async progress => {
            progress.report({ message: 'Removing Chromium...' });

            await engine!.request(
                'DELETE',
                '/api/v1/runtime/chromium',
                undefined,
                60000
            );

            progress.report({ message: 'Chromium removed' });
        }
    );

    vscode.window.showInformationMessage(
        'TypeWriter Print: Chromium has been removed.'
    );
}

export function activate(context: vscode.ExtensionContext): void {
    const output = vscode.window.createOutputChannel('TypeWriter Print');

    const runtimePath =
        context.extensionMode === vscode.ExtensionMode.Development
            ? path.join(
                context.extensionPath,
                '.dev-runtime',
                'runtime'
            )
            : context.globalStorageUri.fsPath;

    engine = new EngineController(
        context.extensionPath,
        runtimePath,
        output
    );

    context.subscriptions.push(output);

    const printCommand = vscode.commands.registerCommand(
        'typewriter-print.print',
        async () => {
            const editor = vscode.window.activeTextEditor;

            if (!editor) {
                vscode.window.showWarningMessage(
                    'Open a document before printing.'
                );
                return;
            }

            const content = editor.document.getText();

            if (!content.trim()) {
                vscode.window.showWarningMessage(
                    'The document is empty.'
                );
                return;
            }

            try {
                const printerResponse = await engine!.request<PrinterResponse>(
                    'GET',
                    '/api/v1/printers'
                );

                const settings = await showPrintDialog({
                    fileName: path.basename(
                        editor.document.fileName || 'Untitled'
                    ),
                    languageId: editor.document.languageId,
                    printers: printerResponse.printers.map(
                        printer => printer.name
                    )
                });

                if (!settings) {
                    return;
                }

                await vscode.window.withProgress(
                    {
                        location: vscode.ProgressLocation.Notification,
                        title: 'TypeWriter Print',
                        cancellable: false
                    },
                    async () => {
                        const created = await engine!.request<PrintJob>(
                            'POST',
                            '/api/v1/jobs',
                            {
                                document: {
                                    content,
                                    format: 'text'
                                },
                                rendererId: settings.rendererId,
                                printOptions: {
                                    printerName: settings.printerName,
                                    copies: settings.copies,
                                    paperSize: settings.paperSize,
                                    orientation: settings.orientation,
                                    colorMode: settings.colorMode
                                }
                            }
                        );

                        const ready = await engine!.waitForStatus(
                            created.id,
                            ['ready'],
                            30000
                        );

                        if (ready.status !== 'ready') {
                            throw new Error(
                                `Document is not ready: ${ready.status}`
                            );
                        }

                        await engine!.request<PrintJob>(
                            'POST',
                            `/api/v1/jobs/${encodeURIComponent(created.id)}/print`,
                            {}
                        );

                        const result = await engine!.waitForStatus(
                            created.id,
                            ['completed', 'cancelled'],
                            120000
                        );

                        if (result.status === 'cancelled') {
                            vscode.window.showWarningMessage(
                                'Printing was cancelled.'
                            );
                            return;
                        }

                        vscode.window.showInformationMessage(
                            'TypeWriter Print: document sent to printer.'
                        );
                    }
                );
            } catch (error) {
                const message = getErrorMessage(error);

                output.appendLine(`Print failed: ${message}`);

                vscode.window.showErrorMessage(
                    `TypeWriter Print: ${message}`
                );
            }
        }
    );

    const installChromiumCommand = vscode.commands.registerCommand(
        'typewriter-print.installChromium',
        async () => {
            try {
                await installChromium(output);
            } catch (error) {
                const message = getErrorMessage(error);

                output.appendLine(`Chromium installation failed: ${message}`);

                vscode.window.showErrorMessage(
                    `TypeWriter Print: ${message}`
                );
            }
        }
    );

    const removeChromiumCommand = vscode.commands.registerCommand(
        'typewriter-print.removeChromium',
        async () => {
            try {
                await removeChromium();
            } catch (error) {
                const message = getErrorMessage(error);

                output.appendLine(`Chromium removal failed: ${message}`);

                vscode.window.showErrorMessage(
                    `TypeWriter Print: ${message}`
                );
            }
        }
    );

    context.subscriptions.push(
        printCommand,
        installChromiumCommand,
        removeChromiumCommand
    );

    void engine.start().catch(error => {
        const message = getErrorMessage(error);

        output.appendLine(`Engine startup failed: ${message}`);

        vscode.window.showErrorMessage(
            `TypeWriter Print Engine could not start: ${message}`
        );
    });
}

export async function deactivate(): Promise<void> {
    await engine?.stop();
    engine = undefined;
}
