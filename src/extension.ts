
import * as vscode from 'vscode';
import * as http from 'http';
import * as path from 'path';
import { spawn, ChildProcess } from 'child_process';
import { showPrintDialog, PrintDialogResult } from './ui/printDialog';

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

interface RuntimeSnapshot {
    componentId: string;
    status: string;
    progress: {
        stage: string;
        percent: number | null;
        artifact?: string;
    };
}

interface RuntimeOperationResult<T> {
    done: true;
    value?: T;
    error?: unknown;
}

interface PrintDocument {
    format: 'text' | 'pdf' | 'markdown';
    content?: string;
    filePath?: string;
    sourceDirectory?: string;
}

type RuntimeProgress = vscode.Progress<{
    message?: string;
    increment?: number;
}>;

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

    log(message: string): void {
        this.output.appendLine(message);
    }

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

            const browsersPath = path.join(
                this.runtimePath,
                'components'
            );

            this.output.appendLine('Starting TypeWriter Print Engine...');
            this.output.appendLine(
                `Runtime directory: ${this.runtimePath}`
            );
            this.output.appendLine(
                `Playwright browsers directory: ${browsersPath}`
            );

            const child = spawn(process.execPath, [enginePath], {
                cwd: this.extensionPath,
                windowsHide: true,
                env: {
                    ...process.env,
                    ELECTRON_RUN_AS_NODE: '1',
                    TYPEWRITER_PRINT_PORT: '0',
                    TYPEWRITER_RUNTIME_PATH: this.runtimePath,
                    PLAYWRIGHT_BROWSERS_PATH: browsersPath,
                    PLAYWRIGHT_SKIP_BROWSER_GC: '1'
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

                this.output.show(true);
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

/**
 * Выполняет операцию и одновременно отслеживает прогресс Runtime Manager.
 *
 * Один механизм используется для:
 * - ручной установки и удаления компонентов;
 * - автоматической установки компонентов во время печати.
 */
async function runWithRuntimeProgress<T>(
    title: string,
    componentIds: string[],
    operation: () => Promise<T>,
    timeoutMs: number
): Promise<T> {
    const controller = engine;

    if (!controller) {
        throw new Error('Print Engine is not initialized.');
    }

    let operationFinished = false;
    let operationValue: T | undefined;
    let operationError: unknown;

    const operationPromise: Promise<void> = operation().then(
        value => {
            operationValue = value;
            operationFinished = true;
        },
        error => {
            operationError = error;
            operationFinished = true;
        }
    );

    const deadline = Date.now() + timeoutMs;

    let previousPercent = 0;
    let lastMessage = '';
    let progressReference: RuntimeProgress | undefined;

    try {
        await vscode.window.withProgress(
            {
                location: vscode.ProgressLocation.Notification,
                title,
                cancellable: false
            },
            async progress => {
                progressReference = progress;

                if (componentIds.length === 0) {
                    progress.report({
                        message: 'Preparing document...'
                    });
                }

                while (!operationFinished && Date.now() < deadline) {
                    for (const componentId of componentIds) {
                        if (operationFinished) {
                            break;
                        }

                        try {
                            const snapshot =
                                await controller.request<RuntimeSnapshot>(
                                    'GET',
                                    `/api/v1/runtime/${encodeURIComponent(componentId)}`
                                );

                            const runtimeProgress = snapshot.progress;
                            const artifact =
                                runtimeProgress.artifact ||
                                runtimeProgress.stage ||
                                componentId;

                            const percent = runtimeProgress.percent;

                            const message = percent !== null
                                ? `${artifact}: ${percent}%`
                                : `${artifact}...`;

                            if (message !== lastMessage) {
                                lastMessage = message;

                                if (percent !== null) {
                                    const safePercent = Math.max(
                                        0,
                                        Math.min(100, percent)
                                    );

                                    const increment = Math.max(
                                        0,
                                        safePercent - previousPercent
                                    );

                                    previousPercent = Math.max(
                                        previousPercent,
                                        safePercent
                                    );

                                    progress.report({
                                        message,
                                        increment
                                    });
                                } else {
                                    progress.report({ message });
                                }
                            }

                            if (
                                snapshot.status === 'failed' ||
                                snapshot.status === 'ready' ||
                                snapshot.status === 'not-installed'
                            ) {
                                // Состояние компонента отображается,
                                // но завершение операции определяет operationPromise.
                            }
                        } catch (error) {
                            controller.log(
                                `Runtime progress polling failed for ${componentId}: ${getErrorMessage(error)}`
                            );
                        }
                    }

                    if (!operationFinished) {
                        await new Promise(resolve => setTimeout(resolve, 250));
                    }
                }

                if (!operationFinished) {
                    throw new Error('Runtime operation timed out.');
                }

                await operationPromise;
            }
        );
    } catch (error) {
        if (!operationFinished) {
            // Операция могла завершиться чуть позже таймаута уведомления.
            void operationPromise;
        }

        throw error;
    } finally {
        progressReference = undefined;
    }

    if (operationError !== undefined) {
        throw operationError;
    }

    return operationValue as T;
}

async function runRuntimeOperation(
    componentId: string,
    method: 'POST' | 'DELETE',
    title: string,
    successMessage: string,
    timeoutMs: number
): Promise<void> {
    const controller = engine;

    if (!controller) {
        throw new Error('Print Engine is not initialized.');
    }

    await runWithRuntimeProgress(
        title,
        [componentId],
        () => controller.request<unknown>(
            method,
            `/api/v1/runtime/${encodeURIComponent(componentId)}`,
            undefined,
            timeoutMs
        ),
        timeoutMs
    );

    const finalSnapshot = await controller.request<RuntimeSnapshot>(
        'GET',
        `/api/v1/runtime/${encodeURIComponent(componentId)}`
    );

    controller.log(
        `${componentId} operation finished: ${finalSnapshot.status}`
    );

    vscode.window.showInformationMessage(successMessage);
}

async function installChromium(): Promise<void> {
    await runRuntimeOperation(
        'chromium',
        'POST',
        'TypeWriter Print: Chromium Install',
        'Chromium installed',
        10 * 60 * 1000
    );
}

async function removeChromium(): Promise<void> {
    await runRuntimeOperation(
        'chromium',
        'DELETE',
        'TypeWriter Print: Chromium Remove',
        'Chromium removed',
        60000
    );
}

async function installPdfium(): Promise<void> {
    await runRuntimeOperation(
        'pdfium',
        'POST',
        'TypeWriter Print: PDFium Install',
        'PDFium installed',
        10 * 60 * 1000
    );
}

async function removePdfium(): Promise<void> {
    await runRuntimeOperation(
        'pdfium',
        'DELETE',
        'TypeWriter Print: PDFium Remove',
        'PDFium removed',
        60000
    );
}

async function submitPrintJob(
    document: PrintDocument,
    settings: PrintDialogResult
): Promise<void> {
    const controller = engine;

    if (!controller) {
        throw new Error('Print Engine is not initialized.');
    }

    const requiredComponents =
        document.format === 'pdf'
            ? ['pdfium']
            : document.format === 'markdown'
                ? ['chromium']
                : [];

    await runWithRuntimeProgress(
        'TypeWriter Print',
        requiredComponents,
        async () => {
            const created = await controller.request<PrintJob>(
                'POST',
                '/api/v1/jobs',
                {
                    document,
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

            const ready = await controller.waitForStatus(
                created.id,
                ['ready'],
                10 * 60 * 1000
            );

            if (ready.status !== 'ready') {
                throw new Error(
                    `Document is not ready: ${ready.status}`
                );
            }

            return created;
        },
        10 * 60 * 1000
    ).then(async created => {
        await vscode.window.withProgress(
            {
                location: vscode.ProgressLocation.Notification,
                title: 'TypeWriter Print: Sending to printer',
                cancellable: false
            },
            async () => {
                await controller.request<PrintJob>(
                    'POST',
                    `/api/v1/jobs/${encodeURIComponent(created.id)}/print`,
                    {}
                );

                const result = await controller.waitForStatus(
                    created.id,
                    ['completed', 'cancelled'],
                    10 * 60 * 1000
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
    });
}

async function getPrintSettings(
    fileName: string,
    languageId: string
): Promise<PrintDialogResult | undefined> {
    const controller = engine;

    if (!controller) {
        throw new Error('Print Engine is not initialized.');
    }

    const printerResponse = await controller.request<PrinterResponse>(
        'GET',
        '/api/v1/printers'
    );

    return showPrintDialog({
        fileName,
        languageId,
        printers: printerResponse.printers.map(printer => printer.name)
    });
}

async function printPdfFile(pdfUri: vscode.Uri): Promise<void> {
    if (path.extname(pdfUri.fsPath).toLowerCase() !== '.pdf') {
        throw new Error('Selected file is not a PDF document.');
    }

    if (pdfUri.scheme !== 'file') {
        throw new Error(
            'PDF printing currently requires a local file.'
        );
    }

    const settings = await getPrintSettings(
        path.basename(pdfUri.fsPath),
        'pdf'
    );

    if (!settings) {
        return;
    }

    await submitPrintJob(
        {
            format: 'pdf',
            filePath: path.resolve(pdfUri.fsPath)
        },
        settings
    );
}

function getActivePdfUri(): vscode.Uri | undefined {
    const activeTab =
        vscode.window.tabGroups.activeTabGroup.activeTab;

    const input = activeTab?.input as
        | { uri?: vscode.Uri }
        | undefined;

    const uri = input?.uri;

    if (!uri || typeof uri.fsPath !== 'string') {
        return undefined;
    }

    if (path.extname(uri.fsPath).toLowerCase() !== '.pdf') {
        return undefined;
    }

    return uri;
}

function createPrintDocument(
    document: vscode.TextDocument,
    content: string,
    settings: PrintDialogResult
): PrintDocument {
    const isRenderedMarkdown =
        document.languageId === 'markdown' &&
        settings.rendererId === 'markdown-rendered';

    if (!isRenderedMarkdown) {
        return {
            format: 'text',
            content
        };
    }

    const sourceDirectory = document.uri.scheme === 'file'
        ? path.dirname(document.uri.fsPath)
        : undefined;

    return {
        format: 'markdown',
        content,
        sourceDirectory
    };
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
            try {
                const pdfUri = getActivePdfUri();

                if (pdfUri) {
                    await printPdfFile(pdfUri);
                    return;
                }

                const editor = vscode.window.activeTextEditor;

                if (!editor) {
                    vscode.window.showWarningMessage(
                        'Open a text or PDF document before printing.'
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

                const settings = await getPrintSettings(
                    path.basename(
                        editor.document.fileName || 'Untitled'
                    ),
                    editor.document.languageId
                );

                if (!settings) {
                    return;
                }

                const printDocument = createPrintDocument(
                    editor.document,
                    content,
                    settings
                );

                await submitPrintJob(
                    printDocument,
                    settings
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

    const printPdfCommand = vscode.commands.registerCommand(
        'typewriter-print.printPdf',
        async (resource?: vscode.Uri) => {
            try {
                let pdfUri = resource;

                if (!pdfUri) {
                    const selected = await vscode.window.showOpenDialog({
                        canSelectFiles: true,
                        canSelectFolders: false,
                        canSelectMany: false,
                        openLabel: 'Выбрать PDF для печати',
                        filters: {
                            PDF: ['pdf']
                        }
                    });

                    if (!selected || selected.length === 0) {
                        return;
                    }

                    pdfUri = selected[0];
                }

                await printPdfFile(pdfUri);
            } catch (error) {
                const message = getErrorMessage(error);

                output.appendLine(`PDF print failed: ${message}`);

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
                await installChromium();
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

    const installPdfiumCommand = vscode.commands.registerCommand(
        'typewriter-print.installPdfium',
        async () => {
            try {
                await installPdfium();
            } catch (error) {
                const message = getErrorMessage(error);

                output.appendLine(`PDFium installation failed: ${message}`);

                vscode.window.showErrorMessage(
                    `TypeWriter Print: ${message}`
                );
            }
        }
    );

    const removePdfiumCommand = vscode.commands.registerCommand(
        'typewriter-print.removePdfium',
        async () => {
            try {
                await removePdfium();
            } catch (error) {
                const message = getErrorMessage(error);

                output.appendLine(`PDFium removal failed: ${message}`);

                vscode.window.showErrorMessage(
                    `TypeWriter Print: ${message}`
                );
            }
        }
    );

    context.subscriptions.push(
        printCommand,
        printPdfCommand,
        installChromiumCommand,
        removeChromiumCommand,
        installPdfiumCommand,
        removePdfiumCommand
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
