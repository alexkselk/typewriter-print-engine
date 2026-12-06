
import { PrintAdapter } from './printAdapter';
import { WindowsPrintAdapter } from './windows/windowsPrintAdapter';

export function createPrintAdapter(): PrintAdapter {
    switch (process.platform) {
        case 'win32':
            return new WindowsPrintAdapter();

        default:
            throw new Error(
                `Printing is not supported on platform: ${process.platform}`
            );
    }
}
