
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';

import katex from 'katex';
import { marked } from 'marked';
import { chromium } from 'playwright';

export interface MarkdownRenderRequest {
    content: string;
    executablePath: string;
    sourceDirectory?: string;
    paperSize?: string;
    orientation?: 'portrait' | 'landscape';
}

export interface MarkdownRenderResult {
    pdfPath: string;
    temporaryDirectory: string;
}

interface ProtectedPart {
    marker: string;
    source: string;
    block: boolean;
}

interface MathPart {
    marker: string;
    html: string;
}

export class MarkdownRenderer {
    readonly id = 'markdown-rendered';

    async render(
        request: MarkdownRenderRequest
    ): Promise<MarkdownRenderResult> {
        if (!request.content.trim()) {
            throw new Error('Markdown document is empty.');
        }

        if (!request.executablePath) {
            throw new Error('Chromium executable path is missing.');
        }

        const temporaryDirectory = await fs.mkdtemp(
            path.join(os.tmpdir(), 'typewriter-print-')
        );

        const pdfPath = path.join(temporaryDirectory, 'document.pdf');

        let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;

        try {
            const html = await this.createHtml(
                request.content,
                request.sourceDirectory
            );

            browser = await chromium.launch({
                headless: true,
                executablePath: request.executablePath
            });

            const browserContext = await browser.newContext({
                javaScriptEnabled: false
            });

            const page = await browserContext.newPage();

            await page.route('**/*', async route => {
                const protocol = new URL(route.request().url()).protocol;

                if (protocol === 'http:' || protocol === 'https:') {
                    await route.abort();
                    return;
                }

                await route.continue();
            });

            await page.setContent(html, {
                waitUntil: 'load',
                timeout: 60000
            });

            await page.evaluate(async () => {
                await (globalThis as any).document.fonts.ready;
            });

            await page.pdf({
                path: pdfPath,
                format: this.getPaperFormat(request.paperSize),
                landscape: request.orientation === 'landscape',
                printBackground: true,
                preferCSSPageSize: false,
                displayHeaderFooter: false,
                margin: {
                    top: '18mm',
                    right: '17mm',
                    bottom: '18mm',
                    left: '17mm'
                }
            });

            await browserContext.close();

            return {
                pdfPath,
                temporaryDirectory
            };
        } catch (error) {
            await fs.rm(temporaryDirectory, {
                recursive: true,
                force: true
            });

            throw error;
        } finally {
            if (browser) {
                await browser.close().catch(() => undefined);
            }
        }
    }

    private async createHtml(
        source: string,
        sourceDirectory?: string
    ): Promise<string> {
        const protectedParts: ProtectedPart[] = [];
        const mathParts: MathPart[] = [];

        let preparedSource = source;

        const protectCode = (
            value: string,
            block: boolean
        ): string => {
            const index = protectedParts.length;

            const marker = block
                ? `<div data-typewriter-code="${index}"></div>`
                : `TYPEWRITERCODE${index}END`;

            protectedParts.push({
                marker,
                source: value,
                block
            });

            return marker;
        };

        // Fenced code blocks are converted directly to HTML.
        // Their contents are not passed through the Markdown parser again.
        preparedSource = preparedSource.replace(
            /(^|\n)(```|~~~)([^\n]*)\n([\s\S]*?)\n\2[ \t]*(?=\n|$)/g,
            (
                _match,
                prefix: string,
                _fence: string,
                info: string,
                code: string
            ) => {
                const language = info.trim().split(/\s+/, 1)[0] ?? '';

                const languageClass = language
                    ? ` class="language-${this.escapeHtml(language)}"`
                    : '';

                // The newline before the closing fence is part of the code block.
                const codeHtml =
                    `<pre><code${languageClass}>` +
                    `${this.escapeHtml(`${code}\n`)}` +
                    '</code></pre>';

                return `${prefix}${protectCode(codeHtml, true)}`;
            }
        );

        // Protect inline code before processing formulas.
        preparedSource = preparedSource.replace(
            /(`+)([\s\S]*?)\1/g,
            value => protectCode(value, false)
        );

        const protectMath = (
            expression: string,
            displayMode: boolean
        ): string => {
            const index = mathParts.length;

            const marker = displayMode
                ? `<div data-typewriter-math="${index}"></div>`
                : `TYPEWRITERMATH${index}END`;

            let rendered: string;

            try {
                rendered = katex.renderToString(expression.trim(), {
                    displayMode,
                    throwOnError: false,
                    strict: 'ignore',
                    trust: false
                });
            } catch {
                rendered =
                    `<span class="math-error">` +
                    `${this.escapeHtml(expression)}` +
                    '</span>';
            }

            mathParts.push({
                marker,
                html: displayMode
                    ? `<div class="math-display">${rendered}</div>`
                    : `<span class="math-inline">${rendered}</span>`
            });

            return marker;
        };

        // Display formulas.
        preparedSource = preparedSource.replace(
            /\$\$([\s\S]+?)\$\$/g,
            (_match, expression: string) =>
                protectMath(expression, true)
        );

        preparedSource = preparedSource.replace(
            /\\\[([\s\S]+?)\\\]/g,
            (_match, expression: string) =>
                protectMath(expression, true)
        );

        // Inline formulas.
        preparedSource = preparedSource.replace(
            /\\\((.+?)\\\)/g,
            (_match, expression: string) =>
                protectMath(expression, false)
        );

        preparedSource = preparedSource.replace(
            /(?<!\\)\$(?!\$)([^\n$]+?)(?<!\\)\$/g,
            (_match, expression: string) =>
                protectMath(expression, false)
        );

        let renderedMarkdown = await marked.parse(preparedSource, {
            gfm: true,
            breaks: false
        });

        // Restore rendered formulas.
        for (const part of mathParts) {
            renderedMarkdown = renderedMarkdown.replaceAll(
                part.marker,
                part.html
            );
        }

        // Restore code blocks and inline code.
        // Block code is already HTML and must not be parsed again.
        for (const part of protectedParts) {
            const renderedCode = part.block
                ? part.source
                : await marked.parseInline(part.source);

            renderedMarkdown = renderedMarkdown.replaceAll(
                part.marker,
                renderedCode
            );
        }

        const katexDirectory = path.dirname(
            require.resolve('katex/dist/katex.min.css')
        );

        const katexCssPath = path.join(
            katexDirectory,
            'katex.min.css'
        );

        let katexCss = await fs.readFile(katexCssPath, 'utf8');

        const fontsDirectory = path.join(katexDirectory, 'fonts');

        katexCss = katexCss.replace(
            /url\((['"]?)(fonts\/[^)'"]+)\1\)/g,
            (_match, _quote: string, fontRelativePath: string) => {
                const fontPath = path.join(
                    fontsDirectory,
                    path.basename(fontRelativePath)
                );

                return `url("${pathToFileURL(fontPath).href}")`;
            }
        );

        const baseDirectory = sourceDirectory
            ? path.resolve(sourceDirectory)
            : process.cwd();

        const baseUrl = pathToFileURL(
            `${baseDirectory}${path.sep}`
        ).href;

        return `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<base href="${this.escapeHtml(baseUrl)}">
<title>TypeWriter Print</title>
<style>
${katexCss}
</style>
<style>
@page {
    size: auto;
}

* {
    box-sizing: border-box;
}

html {
    color: #202124;
    background: #ffffff;
    font-family: Arial, "Segoe UI", sans-serif;
    font-size: 10.5pt;
    line-height: 1.55;
}

body {
    margin: 0;
    padding: 0;
    overflow-wrap: anywhere;
}

h1, h2, h3, h4, h5, h6 {
    color: #111111;
    line-height: 1.25;
    page-break-after: avoid;
    break-after: avoid;
    margin-top: 1.35em;
    margin-bottom: 0.55em;
}

h1 {
    font-size: 23pt;
    border-bottom: 1px solid #dddddd;
    padding-bottom: 0.25em;
}

h2 {
    font-size: 18pt;
    border-bottom: 1px solid #e5e5e5;
    padding-bottom: 0.2em;
}

h3 { font-size: 14pt; }
h4 { font-size: 12pt; }

p {
    margin: 0.55em 0 0.85em;
    orphans: 3;
    widows: 3;
}

a {
    color: #1558a6;
    text-decoration: underline;
}

img {
    max-width: 100%;
    max-height: 240mm;
    object-fit: contain;
    page-break-inside: avoid;
    break-inside: avoid;
}

blockquote {
    margin: 1em 0;
    padding: 0.2em 1em;
    color: #444444;
    border-left: 3px solid #aaaaaa;
    background: #f5f5f5;
    page-break-inside: avoid;
    break-inside: avoid;
}

hr {
    border: 0;
    border-top: 1px solid #cccccc;
    margin: 1.5em 0;
}

ul, ol {
    padding-left: 1.8em;
    margin: 0.6em 0 1em;
}

li {
    margin: 0.2em 0;
}

table {
    width: 100%;
    border-collapse: collapse;
    margin: 1em 0;
    font-size: 9pt;
    page-break-inside: auto;
}

thead {
    display: table-header-group;
}

tr {
    page-break-inside: avoid;
    break-inside: avoid;
}

th, td {
    border: 1px solid #bdbdbd;
    padding: 6px 8px;
    text-align: left;
    vertical-align: top;
}

th {
    background: #eeeeee;
    font-weight: 700;
}

pre {
    white-space: pre-wrap;
    overflow-wrap: normal;
    word-break: normal;
    tab-size: 4;
    padding: 10px 12px;
    margin: 0.8em 0 1em;
    border: 1px solid #dddddd;
    border-radius: 3px;
    background: #f5f5f5;
    font-family: Consolas, "Courier New", monospace;
    font-size: 8.5pt;
    line-height: 1.4;
    page-break-inside: avoid;
    break-inside: avoid;
}

pre code {
    display: block;
    white-space: inherit;
    overflow-wrap: inherit;
    word-break: inherit;
    tab-size: inherit;
    font-family: inherit;
    font-size: inherit;
    line-height: inherit;
}

code {
    font-family: Consolas, "Courier New", monospace;
    font-size: 0.9em;
}

:not(pre) > code {
    padding: 1px 4px;
    border-radius: 3px;
    background: #eeeeee;
}

.math-display {
    overflow: hidden;
    margin: 1em 0;
    text-align: center;
    page-break-inside: avoid;
    break-inside: avoid;
}

.math-inline {
    white-space: nowrap;
}

.math-error {
    color: #a00000;
    white-space: pre-wrap;
}

.katex-display {
    margin: 0.7em 0;
}

.task-list-item {
    list-style: none;
}

input[type="checkbox"] {
    margin-right: 0.45em;
}

@media print {
    a {
        color: inherit;
    }

    pre, blockquote, table, img, .math-display {
        page-break-inside: avoid;
        break-inside: avoid;
    }
}
</style>
</head>
<body>
${renderedMarkdown}
</body>
</html>`;
    }

    private getPaperFormat(
        paperSize?: string
    ): 'A3' | 'A4' | 'A5' | 'Legal' | 'Letter' | 'Tabloid' {
        switch ((paperSize ?? 'A4').toUpperCase()) {
            case 'A3': return 'A3';
            case 'A5': return 'A5';
            case 'LEGAL': return 'Legal';
            case 'LETTER': return 'Letter';
            case 'TABLOID': return 'Tabloid';
            default: return 'A4';
        }
    }

    private escapeHtml(value: string): string {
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
}
