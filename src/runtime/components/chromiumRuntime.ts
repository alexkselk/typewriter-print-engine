
import { spawn } from 'child_process';
import * as fs from 'fs/promises';
import * as path from 'path';

import {
    RuntimeComponent,
    RuntimeProgressReporter
} from '../runtimeManager';

export class ChromiumRuntime implements RuntimeComponent {
    readonly id = 'chromium';

    async ensure(
        runtimePath: string,
        reportProgress: RuntimeProgressReporter
    ): Promise<string> {
        reportProgress({
            status: 'checking',
            stage: 'Checking installation',
            percent: null
        });

        const browsersPath = path.join(runtimePath, 'components');

        await fs.mkdir(browsersPath, { recursive: true });

        process.env.PLAYWRIGHT_BROWSERS_PATH = browsersPath;
        process.env.PLAYWRIGHT_SKIP_BROWSER_GC = '1';

        const { chromium } = await import('playwright');
        const executablePath = this.getHeadlessShellPath(chromium);

        if (await this.verifyBrowser(chromium, executablePath)) {
            return executablePath;
        }

        await this.downloadBrowser(reportProgress);

        reportProgress({
            status: 'verifying',
            stage: 'Verifying Chromium Headless Shell',
            percent: null,
            artifact: 'Chromium Headless Shell'
        });

        if (!(await this.verifyBrowser(chromium, executablePath))) {
            throw new Error(
                'Chromium Headless Shell was downloaded but could not be launched.'
            );
        }

        return executablePath;
    }

    async remove(
        runtimePath: string,
        reportProgress: RuntimeProgressReporter
    ): Promise<void> {
        const browsersPath = path.join(runtimePath, 'components');

        reportProgress({
            stage: 'Removing Chromium',
            percent: null
        });

        let entries: string[];

        try {
            entries = await fs.readdir(browsersPath);
        } catch (error) {
            if (
                error instanceof Error &&
                'code' in error &&
                error.code === 'ENOENT'
            ) {
                return;
            }

            throw error;
        }

        const directories = entries.filter(name =>
            /^(chromium|chromium_headless_shell|ffmpeg|winldd)-/.test(name)
        );

        for (let index = 0; index < directories.length; index++) {
            const directory = directories[index];

            reportProgress({
                stage: `Removing ${directory}`,
                percent: directories.length > 0
                    ? Math.round(
                        ((index + 1) / directories.length) * 100
                    )
                    : null,
                artifact: directory
            });

            await fs.rm(path.join(browsersPath, directory), {
                recursive: true,
                force: true
            });
        }
    }

    private getHeadlessShellPath(
        chromium: typeof import('playwright').chromium
    ): string {
        const browserPath = chromium.executablePath();
        const browserDirectory = path.dirname(path.dirname(browserPath));
        const revision = this.getBrowserRevision(chromium);

        return path.join(
            browserDirectory,
            '..',
            `chromium_headless_shell-${revision}`,
            'chrome-headless-shell-win64',
            'chrome-headless-shell.exe'
        );
    }

    private getBrowserRevision(
        chromium: typeof import('playwright').chromium
    ): string {
        const browserPath = chromium.executablePath();
        const match = browserPath.match(/chromium-(\d+)/);

        if (!match) {
            throw new Error(
                `Cannot determine Playwright Chromium revision from: ${browserPath}`
            );
        }

        return match[1];
    }

    private async verifyBrowser(
        chromium: typeof import('playwright').chromium,
        executablePath: string
    ): Promise<boolean> {
        let browser;

        try {
            await fs.access(executablePath);

            browser = await chromium.launch({
                headless: true,
                executablePath
            });

            await browser.close();

            return true;
        } catch (error) {
            const message = error instanceof Error
                ? error.stack ?? error.message
                : String(error);

            process.stderr.write(
                `\n[Chromium verification error]\n${message}\n\n`
            );

            if (browser) {
                await browser.close().catch(() => undefined);
            }

            return false;
        }
    }

    private async downloadBrowser(
        reportProgress: RuntimeProgressReporter
    ): Promise<void> {
        const cliPath = path.resolve(
            process.cwd(),
            'node_modules',
            'playwright',
            'cli.js'
        );

        await fs.access(cliPath);

        await new Promise<void>((resolve, reject) => {
            const child = spawn(
                process.execPath,
                [
                    cliPath,
                    'install',
                    'chromium',
                    '--only-shell'
                ],
                {
                    cwd: process.cwd(),
                    env: process.env,
                    windowsHide: true,
                    stdio: ['ignore', 'pipe', 'pipe']
                }
            );

            let stdoutBuffer = '';
            let stderrBuffer = '';

            let currentArtifact = 'Chromium Headless Shell';
            let lastPercent = -1;
            let settled = false;

            const finish = (error?: Error): void => {
                if (settled) {
                    return;
                }

                settled = true;

                if (error) {
                    reject(error);
                } else {
                    resolve();
                }
            };

            const cleanLine = (line: string): string => {
                return line.replace(
                    /\x1B(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1B\\))/g,
                    ''
                ).trim();
            };

            const processLine = (rawLine: string): void => {
                const line = cleanLine(rawLine);

                if (!line) {
                    return;
                }

                // Playwright сообщает название артефакта отдельно.
                const downloading = line.match(
                    /^Downloading\s+(.+)$/i
                );

                if (downloading) {
                    currentArtifact = downloading[1]
                        .replace(/\s+from\s+https?:\/\/.*$/i, '')
                        .trim();

                    lastPercent = -1;

                    reportProgress({
                        status: 'downloading',
                        stage: 'Downloading',
                        percent: 0,
                        artifact: currentArtifact
                    });

                    return;
                }

                // Формат Playwright 1.65.2 в режиме stdout pipe:
                // |■■■■■■                    |  20% of 115.1 MiB
                const percentMatch = line.match(
                    /(\d{1,3})\s*%\s*(?:of\b|$)/
                );

                if (percentMatch) {
                    const percent = Math.max(
                        0,
                        Math.min(100, Number(percentMatch[1]))
                    );

                    if (percent !== lastPercent) {
                        lastPercent = percent;

                        reportProgress({
                            status: 'downloading',
                            stage: 'Downloading',
                            percent,
                            artifact: currentArtifact
                        });
                    }

                    return;
                }

                // Playwright выводит это после распаковки архива.
                const downloaded = line.match(
                    /^(.+?) downloaded to /i
                );

                if (downloaded) {
                    currentArtifact = downloaded[1].trim();

                    reportProgress({
                        status: 'downloading',
                        stage: 'Downloaded',
                        percent: 100,
                        artifact: currentArtifact
                    });
                }
            };

            const processChunk = (
                chunk: Buffer,
                stream: NodeJS.WriteStream,
                getBuffer: () => string,
                setBuffer: (value: string) => void
            ): void => {
                const value = chunk.toString('utf8');

                // Сохраняем исходный вывод в консоли.
                stream.write(value);

                // Каждый поток имеет собственный буфер.
                let buffer = getBuffer() + value;

                const lines = buffer.split(/[\r\n]+/);
                buffer = lines.pop() ?? '';

                setBuffer(buffer);

                for (const line of lines) {
                    processLine(line);
                }
            };

            child.stdout?.on('data', (chunk: Buffer) => {
                processChunk(
                    chunk,
                    process.stdout,
                    () => stdoutBuffer,
                    value => {
                        stdoutBuffer = value;
                    }
                );
            });

            child.stderr?.on('data', (chunk: Buffer) => {
                processChunk(
                    chunk,
                    process.stderr,
                    () => stderrBuffer,
                    value => {
                        stderrBuffer = value;
                    }
                );
            });

            child.once('error', error => {
                finish(error);
            });

            child.once('exit', (code, signal) => {
                // Обрабатываем последние незавершённые строки.
                if (stdoutBuffer.trim()) {
                    processLine(stdoutBuffer);
                }

                if (stderrBuffer.trim()) {
                    processLine(stderrBuffer);
                }

                if (code === 0) {
                    finish();
                    return;
                }

                finish(
                    new Error(
                        `Chromium installation failed. Exit code: ${code}, signal: ${signal}`
                    )
                );
            });
        });
    }
}
