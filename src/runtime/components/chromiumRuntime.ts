
import { spawn } from 'child_process';
import * as fs from 'fs/promises';
import * as path from 'path';

import {
    RuntimeComponent,
    RuntimeProgress,
    RuntimeStatus
} from '../runtimeManager';

export class ChromiumRuntime implements RuntimeComponent {
    readonly id = 'chromium';

    private status: RuntimeStatus = 'not-installed';

    private progress: RuntimeProgress = {
        stage: 'Not installed',
        percent: null
    };

    getStatus(): RuntimeStatus {
        return this.status;
    }

    getProgress(): RuntimeProgress {
        return { ...this.progress };
    }

    private setProgress(
        stage: string,
        percent: number | null = null,
        artifact?: string
    ): void {
        this.progress = {
            stage,
            percent,
            ...(artifact ? { artifact } : {})
        };
    }

    async ensure(runtimePath: string): Promise<string> {
        this.status = 'checking';
        this.setProgress('Checking installation');

        try {
            const browsersPath = path.join(runtimePath, 'components');

            await fs.mkdir(browsersPath, { recursive: true });

            process.env.PLAYWRIGHT_BROWSERS_PATH = browsersPath;
            process.env.PLAYWRIGHT_SKIP_BROWSER_GC = '1';

            const { chromium } = await import('playwright');
            const executablePath = this.getHeadlessShellPath(chromium);

            if (await this.verifyBrowser(chromium, executablePath)) {
                this.status = 'ready';
                this.setProgress('Ready', 100);
                return executablePath;
            }

            this.status = 'downloading';
            this.setProgress('Starting download', 0);

            await this.downloadBrowser();

            this.status = 'verifying';
            this.setProgress('Verifying installation');

            if (!(await this.verifyBrowser(chromium, executablePath))) {
                throw new Error(
                    'Chromium Headless Shell was downloaded but could not be launched.'
                );
            }

            this.status = 'ready';
            this.setProgress('Ready', 100);

            return executablePath;
        } catch (error) {
            this.status = 'failed';
            this.setProgress('Installation failed');
            throw error;
        }
    }

    async remove(runtimePath: string): Promise<void> {
        this.status = 'checking';
        this.setProgress('Removing Chromium');

        try {
            const browsersPath = path.join(runtimePath, 'components');

            let entries: string[];

            try {
                entries = await fs.readdir(browsersPath);
            } catch (error) {
                if (
                    error instanceof Error &&
                    'code' in error &&
                    error.code === 'ENOENT'
                ) {
                    this.status = 'not-installed';
                    this.setProgress('Not installed');
                    return;
                }

                throw error;
            }

            const chromiumDirectories = entries.filter(name =>
                /^(chromium|chromium_headless_shell|ffmpeg|winldd)-/.test(name)
            );

            for (const directory of chromiumDirectories) {
                await fs.rm(path.join(browsersPath, directory), {
                    recursive: true,
                    force: true
                });
            }

            this.status = 'not-installed';
            this.setProgress('Not installed');
        } catch (error) {
            this.status = 'failed';
            this.setProgress('Removal failed');
            throw error;
        }
    }

    private getHeadlessShellPath(
        chromium: typeof import('playwright').chromium
    ): string {
        const browserPath = chromium.executablePath();

        const browserDirectory = path.dirname(
            path.dirname(browserPath)
        );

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
                `\n[Chromium Headless Shell verification error]\n${message}\n\n`
            );

            if (browser) {
                await browser.close().catch(() => undefined);
            }

            return false;
        }
    }

    private async downloadBrowser(): Promise<void> {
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

            let lineBuffer = '';
            let parseBuffer = '';
            let currentArtifact = 'Chromium Headless Shell';

            const processOutput = (
                chunk: Buffer,
                stream: NodeJS.WriteStream
            ): void => {
                const value = chunk.toString('utf8');

                // Не теряем исходный вывод Playwright.
                stream.write(value);

                // Ищем проценты непосредственно в потоке,
                // не дожидаясь окончания строки.
                parseBuffer = (parseBuffer + value).slice(-512);

                const cleanBuffer = parseBuffer.replace(
                    /\x1B(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1B\\))/g,
                    ''
                );

                const matches = [
                    ...cleanBuffer.matchAll(/\b(\d{1,3})\s*%/g)
                ];

                if (matches.length > 0) {
                    const rawPercent = Number(
                        matches[matches.length - 1][1]
                    );

                    this.setProgress(
                        'Downloading',
                        Math.max(0, Math.min(100, rawPercent)),
                        currentArtifact
                    );
                }

                // Playwright может обновлять одну строку через \r.
                lineBuffer += value;

                const lines = lineBuffer.split(/[\r\n]+/);
                lineBuffer = lines.pop() ?? '';

                for (const line of lines) {
                    const cleanLine = line.replace(
                        /\x1B(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1B\\))/g,
                        ''
                    ).trim();

                    const downloading = cleanLine.match(
                        /Downloading\s+(.+)/i
                    );

                    if (downloading) {
                        currentArtifact = downloading[1].trim();
                    }
                }
            };

            child.stdout?.on('data', (chunk: Buffer) => {
                processOutput(chunk, process.stdout);
            });

            child.stderr?.on('data', (chunk: Buffer) => {
                processOutput(chunk, process.stderr);
            });

            child.once('error', reject);

            child.once('exit', (code, signal) => {
                if (code === 0) {
                    resolve();
                    return;
                }

                reject(
                    new Error(
                        `Chromium installation failed. Exit code: ${code}, signal: ${signal}`
                    )
                );
            });
        });
    }
}
