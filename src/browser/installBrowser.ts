
import * as path from 'path';

async function main(): Promise<void> {
    const browserPath = path.resolve(
        process.cwd(),
        '.dev-runtime',
        'playwright-browsers'
    );

    process.env.PLAYWRIGHT_BROWSERS_PATH = browserPath;

    const { BrowserManager } = await import('./browserManager');
    const manager = new BrowserManager();

    process.stdout.write('Checking Chromium...\n');

    const executablePath = await manager.ensureInstalled();

    process.stdout.write('\nChromium is ready.\n');
    process.stdout.write(`Status: ${manager.getStatus()}\n`);
    process.stdout.write(`Executable: ${executablePath}\n`);
}

main().catch(error => {
    process.stderr.write(
        `Chromium setup failed: ${String(error)}\n`
    );

    process.exitCode = 1;
});
