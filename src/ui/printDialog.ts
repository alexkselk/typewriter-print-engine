
import * as vscode from 'vscode';
import { randomBytes } from 'crypto';

export interface PrintDialogOptions {
    fileName: string;
    languageId: string;
    printers: string[];
}

export interface PrintDialogResult {
    printerName?: string;
    rendererId: string;
    copies: number;
    paperSize: string;
    orientation: 'portrait' | 'landscape';
    colorMode: 'color' | 'monochrome';
}

export function showPrintDialog(
    options: PrintDialogOptions
): Promise<PrintDialogResult | undefined> {
    return new Promise(resolve => {
        const panel = vscode.window.createWebviewPanel(
            'typewriterPrintDialog',
            `Печать — ${options.fileName}`,
            vscode.ViewColumn.Active,
            {
                enableScripts: true,
                retainContextWhenHidden: false
            }
        );

        const nonce = randomBytes(16).toString('hex');
        const isMarkdown = options.languageId === 'markdown';
        const isPdf = options.languageId === 'pdf';

        const printerOptions = [
            '<option value="">Принтер по умолчанию</option>',
            ...options.printers.map(name =>
                `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`
            )
        ].join('');

        let rendererOptions: string;

        if (isPdf) {
            rendererOptions = `
                <label class="radio-card">
                    <input
                        type="radio"
                        name="renderer"
                        value="pdf-native"
                        checked
                    >
                    <span class="radio-content">
                        <span class="radio-title">Печать PDF</span>
                        <span class="radio-description">
                            Передать исходный PDF непосредственно в Native Addon.
                            Страницы и оформление документа сохраняются.
                        </span>
                    </span>
                </label>
            `;
        } else if (isMarkdown) {
            rendererOptions = `
                <label class="radio-card">
                    <input
                        type="radio"
                        name="renderer"
                        value="plain-text"
                        checked
                    >
                    <span class="radio-content">
                        <span class="radio-title">Исходный текст Markdown</span>
                        <span class="radio-description">
                            Напечатать содержимое файла как обычный текст:
                            с заголовками, разметкой, ссылками и исходным форматированием Markdown.
                        </span>
                    </span>
                </label>

                <label class="radio-card disabled">
                    <input
                        type="radio"
                        name="renderer"
                        value="markdown-rendered"
                        disabled
                    >
                    <span class="radio-content">
                        <span class="radio-title">
                            Отформатированный Markdown
                            <span class="soon">Скоро</span>
                        </span>
                        <span class="radio-description">
                            Напечатать документ в том виде, в котором он отображается
                            в предварительном просмотре VS Code.
                        </span>
                    </span>
                </label>
            `;
        } else {
            rendererOptions = `
                <label class="radio-card">
                    <input
                        type="radio"
                        name="renderer"
                        value="plain-text"
                        checked
                    >
                    <span class="radio-content">
                        <span class="radio-title">Текстовый режим</span>
                        <span class="radio-description">
                            Напечатать содержимое файла как текстовый листинг,
                            сохранив исходный текст и переносы строк.
                        </span>
                    </span>
                </label>
            `;
        }

        panel.webview.html = `
            <!DOCTYPE html>
            <html lang="ru">
            <head>
                <meta charset="UTF-8">
                <meta
                    http-equiv="Content-Security-Policy"
                    content="
                        default-src 'none';
                        style-src ${panel.webview.cspSource} 'unsafe-inline';
                        script-src 'nonce-${nonce}';
                    "
                >
                <meta name="viewport" content="width=device-width, initial-scale=1.0">

                <title>Печать</title>

                <style>
                    body {
                        padding: 20px 24px;
                        max-width: 640px;
                        margin: 0 auto;
                        color: var(--vscode-foreground);
                        font-family: var(--vscode-font-family);
                        font-size: 13px;
                    }

                    h2 {
                        font-size: 20px;
                        font-weight: 500;
                        margin: 0 0 22px;
                    }

                    .section {
                        margin-bottom: 20px;
                    }

                    .section-title {
                        display: block;
                        margin-bottom: 9px;
                        font-size: 13px;
                        font-weight: 600;
                    }

                    select, input[type="number"] {
                        box-sizing: border-box;
                        width: 100%;
                        padding: 7px 9px;
                        color: var(--vscode-dropdown-foreground);
                        background: var(--vscode-dropdown-background);
                        border: 1px solid var(--vscode-dropdown-border);
                        border-radius: 2px;
                    }

                    fieldset {
                        border: none;
                        padding: 0;
                        margin: 0;
                    }

                    .radio-list {
                        display: flex;
                        flex-direction: column;
                        gap: 8px;
                    }

                    .radio-card {
                        display: flex;
                        align-items: flex-start;
                        gap: 10px;
                        padding: 11px 12px;
                        border: 1px solid var(--vscode-panel-border);
                        border-radius: 4px;
                        cursor: pointer;
                        background: var(--vscode-editor-background);
                    }

                    .radio-card:has(input:checked) {
                        border-color: var(--vscode-focusBorder);
                        background: var(--vscode-list-hoverBackground);
                    }

                    .radio-card input {
                        flex: 0 0 auto;
                        margin: 3px 0 0;
                        accent-color: var(--vscode-radio-activeForeground);
                    }

                    .radio-content {
                        display: flex;
                        flex-direction: column;
                        gap: 5px;
                        min-width: 0;
                    }

                    .radio-title {
                        font-weight: 600;
                    }

                    .radio-description {
                        color: var(--vscode-descriptionForeground);
                        line-height: 1.45;
                    }

                    .radio-card.disabled {
                        cursor: not-allowed;
                        opacity: 0.55;
                    }

                    .soon {
                        margin-left: 7px;
                        padding: 2px 6px;
                        border-radius: 3px;
                        background: var(--vscode-badge-background);
                        color: var(--vscode-badge-foreground);
                        font-size: 11px;
                        font-weight: normal;
                    }

                    .row {
                        display: flex;
                        gap: 16px;
                    }

                    .row > div {
                        flex: 1;
                        min-width: 0;
                    }

                    .actions {
                        display: flex;
                        justify-content: flex-end;
                        gap: 10px;
                        margin-top: 26px;
                    }

                    button {
                        padding: 7px 18px;
                        border: none;
                        border-radius: 2px;
                        cursor: pointer;
                    }

                    .primary {
                        color: var(--vscode-button-foreground);
                        background: var(--vscode-button-background);
                    }

                    .primary:hover {
                        background: var(--vscode-button-hoverBackground);
                    }

                    .secondary {
                        color: var(--vscode-button-secondaryForeground);
                        background: var(--vscode-button-secondaryBackground);
                    }

                    button:focus-visible,
                    input:focus-visible,
                    select:focus-visible {
                        outline: 1px solid var(--vscode-focusBorder);
                        outline-offset: 2px;
                    }
                </style>
            </head>

            <body>
                <h2>Параметры печати</h2>

                <form id="print-form">
                    <div class="section">
                        <label class="section-title" for="printer">
                            Принтер
                        </label>
                        <select id="printer">
                            ${printerOptions}
                        </select>
                    </div>

                    <fieldset class="section">
                        <legend class="section-title">Способ печати</legend>
                        <div class="radio-list">
                            ${rendererOptions}
                        </div>
                    </fieldset>

                    <div class="row section">
                        <div>
                            <label class="section-title" for="paper">
                                Формат бумаги
                            </label>
                            <select id="paper">
                                <option value="A4">A4</option>
                                <option value="A3">A3</option>
                                <option value="A5">A5</option>
                                <option value="B4">B4</option>
                                <option value="B5">B5</option>
                                <option value="LETTER">Letter</option>
                                <option value="LEGAL">Legal</option>
                                <option value="EXECUTIVE">Executive</option>
                                <option value="TABLOID">Tabloid</option>
                            </select>
                        </div>

                        <div>
                            <label class="section-title" for="orientation">
                                Ориентация
                            </label>
                            <select id="orientation">
                                <option value="portrait">Книжная</option>
                                <option value="landscape">Альбомная</option>
                            </select>
                        </div>
                    </div>

                    <div class="row section">
                        <div>
                            <label class="section-title" for="copies">
                                Количество копий
                            </label>
                            <input
                                id="copies"
                                type="number"
                                min="1"
                                max="999"
                                value="1"
                            >
                        </div>

                        <div>
                            <label class="section-title" for="color">
                                Цветность
                            </label>
                            <select id="color">
                                <option value="monochrome">Чёрно-белая</option>
                                <option value="color">Цветная</option>
                            </select>
                        </div>
                    </div>

                    <div class="actions">
                        <button
                            type="button"
                            class="secondary"
                            id="cancel"
                        >
                            Отмена
                        </button>

                        <button type="submit" class="primary">
                            Печать
                        </button>
                    </div>
                </form>

                <script nonce="${nonce}">
                    const vscode = acquireVsCodeApi();

                    document.getElementById('cancel').addEventListener(
                        'click',
                        () => vscode.postMessage({ command: 'cancel' })
                    );

                    document.getElementById('print-form').addEventListener(
                        'submit',
                        event => {
                            event.preventDefault();

                            const copies = Number(
                                document.getElementById('copies').value
                            );

                            if (
                                !Number.isInteger(copies) ||
                                copies < 1 ||
                                copies > 999
                            ) {
                                return;
                            }

                            const renderer = document.querySelector(
                                'input[name="renderer"]:checked'
                            );

                            if (!renderer) {
                                return;
                            }

                            vscode.postMessage({
                                command: 'print',
                                printerName: document.getElementById('printer').value,
                                rendererId: renderer.value,
                                copies,
                                paperSize: document.getElementById('paper').value,
                                orientation: document.getElementById('orientation').value,
                                colorMode: document.getElementById('color').value
                            });
                        }
                    );
                </script>
            </body>
            </html>
        `;

        let settled = false;

        const finish = (result?: PrintDialogResult): void => {
            if (settled) {
                return;
            }

            settled = true;
            resolve(result);
            panel.dispose();
        };

        panel.webview.onDidReceiveMessage(message => {
            if (message.command === 'cancel') {
                finish();
                return;
            }

            if (message.command !== 'print') {
                return;
            }

            const copies = Number(message.copies);

            if (
                !Number.isInteger(copies) ||
                copies < 1 ||
                copies > 999
            ) {
                return;
            }

            const expectedRenderer = isPdf
                ? 'pdf-native'
                : 'plain-text';

            if (message.rendererId !== expectedRenderer) {
                return;
            }

            if (
                message.orientation !== 'portrait' &&
                message.orientation !== 'landscape'
            ) {
                return;
            }

            if (
                message.colorMode !== 'color' &&
                message.colorMode !== 'monochrome'
            ) {
                return;
            }

            const allowedPaperSizes = [
                'A4', 'A3', 'A5', 'B4', 'B5',
                'LETTER', 'LEGAL', 'EXECUTIVE', 'TABLOID'
            ];

            if (!allowedPaperSizes.includes(message.paperSize)) {
                return;
            }

            finish({
                printerName: typeof message.printerName === 'string'
                    ? message.printerName || undefined
                    : undefined,
                rendererId: expectedRenderer,
                copies,
                paperSize: message.paperSize,
                orientation: message.orientation,
                colorMode: message.colorMode
            });
        });

        panel.onDidDispose(() => finish());
    });
}

function escapeHtml(value: string): string {
    return value.replace(/[&<>"']/g, character => {
        const entities: Record<string, string> = {
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#39;'
        };

        return entities[character];
    });
}
