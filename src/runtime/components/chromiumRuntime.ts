
import { spawn } from 'child_process';
import * as fs from 'fs/promises';
import * as path from 'path';

import { RuntimeComponent, RuntimeStatus } from '../runtimeManager';

export class ChromiumRuntime implements RuntimeComponent {
    readonly id = 'chromium';

    private status: RuntimeStatus = 'not-installed';

    getStatus(): RuntimeStatus {
        return this.status;
    }

    async ensure(runtimePath: string): Promise<string> {
        this.status = 'checking';

        try {
            const browsersPath = path.join(
                runtimePath,
                'components'
            );

            await fs.mkdir(browsersPath, { recursive: true });

            process.env.PLAYWRIGHT_BROWSERS_PATH = browsersPath;
            process.env.PLAYWRIGHT_SKIP_BROWSER_GC = '1';

            const { chromium } = await import('playwright');

            const executablePath = this.getHeadlessShellPath(chromium);

            if (await this.verifyBrowser(chromium, executablePath)) {
                this.status = 'ready';
                return executablePath;
            }

            this.status = 'downloading';
            await this.downloadBrowser();

            this.status = 'verifying';

            if (!(await this.verifyBrowser(chromium, executablePath))) {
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

    async remove(runtimePath: string): Promise<void> {
        this.status = 'checking';

        try {
            const browsersPath = path.join(
                runtimePath,
                'components'
            );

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
                    return;
                }

                throw error;
            }

            const chromiumDirectories = entries.filter(name =>
                /^(chromium|chromium_headless_shell|ffmpeg|winldd)-/.test(name)
            );

            for (const directory of chromiumDirectories) {
                await fs.rm(
                    path.join(browsersPath, directory),
                    {
                        recursive: true,
                        force: true
                    }
                );
            }

            this.status = 'not-installed';
        } catch (error) {
            this.status = 'failed';
            throw error;
        }
    }

    private getHeadlessShellPath(chromium: typeof import('playwright').chromium): string {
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
