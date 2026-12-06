
import { spawn } from 'child_process';
import * as fs from 'fs/promises';
import * as path from 'path';
import { chromium } from 'playwright';

export type BrowserStatus =
    | 'not-installed'
    | 'checking'
    | 'downloading'
    | 'verifying'
    | 'ready'
    | 'failed';

export class BrowserManager {
    private status: BrowserStatus = 'not-installed';
    private installPromise: Promise<string> | undefined;

    getStatus(): BrowserStatus {
        return this.status;
    }

    async ensureInstalled(): Promise<string> {
        if (this.installPromise) {
            return this.installPromise;
        }

        this.installPromise = this.install().finally(() => {
            this.installPromise = undefined;
        });

        return this.installPromise;
    }

    private getHeadlessShellPath(): string {
        const browserPath = chromium.executablePath();

        const browserDirectory = path.dirname(
            path.dirname(browserPath)
        );

        return path.join(
            browserDirectory,
            '..',
            'chromium_headless_shell-' +
                this.getBrowserRevision(),
            'chrome-headless-shell-win64',
            'chrome-headless-shell.exe'
        );
    }

    private getBrowserRevision(): string {
        const browserPath = chromium.executablePath();
        const match = browserPath.match(/chromium-(\d+)/);

        if (!match) {
            throw new Error(
                `Cannot determine Playwright Chromium revision from: ${browserPath}`
            );
        }

        return match[1];
    }

    private async install(): Promise<string> {
        this.status = 'checking';

        try {
            const executablePath = this.getHeadlessShellPath();

            if (await this.verifyBrowser(executablePath)) {
                this.status = 'ready';
                return executablePath;
            }

            this.status = 'downloading';
            await this.downloadBrowser();

            this.status = 'verifying';

            if (!(await this.verifyBrowser(executablePath))) {
                throw new Error(
                    'Chromium Headless Shell was downloaded but could not be launched.'
                );
            }

            this.status = 'ready';
            return executablePath;
        } catch (error) {
            this.status = 'failed';
            throw error;
        }
    }

    private async verifyBrowser(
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
                    stdio: 'inherit'
                }
            );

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
