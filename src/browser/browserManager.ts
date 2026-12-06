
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

    private async install(): Promise<string> {
        this.status = 'checking';

        try {
            if (await this.verifyBrowser()) {
                this.status = 'ready';
                return chromium.executablePath();
            }

            this.status = 'downloading';
            await this.downloadBrowser();

            this.status = 'verifying';

            if (!(await this.verifyBrowser())) {
                throw new Error(
                    'Chromium was downloaded but could not be launched.'
                );
            }

            this.status = 'ready';
            return chromium.executablePath();
        } catch (error) {
            this.status = 'failed';
            throw error;
        }
    }

    private async verifyBrowser(): Promise<boolean> {
        try {
            await fs.access(chromium.executablePath());

            const browser = await chromium.launch({
                headless: true
            });

            await browser.close();
            return true;
        } catch {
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
                    '--only-shell',
                    '--no-progress'
                ],
                {
                    cwd: process.cwd(),
                    env: process.env,
                    windowsHide: true,
                    stdio: ['ignore', 'pipe', 'pipe']
                }
            );

            child.stdout?.on('data', data => {
                process.stdout.write(`[Chromium] ${data}`);
            });

            child.stderr?.on('data', data => {
                process.stderr.write(`[Chromium] ${data}`);
            });

            child.once('error', reject);

            child.once('exit', code => {
                if (code === 0) {
                    resolve();
                } else {
                    reject(
                        new Error(
                            `Chromium installation failed. Exit code: ${code}`
                        )
                    );
                }
            });
        });
    }
}
