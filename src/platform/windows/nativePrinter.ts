
import * as path from 'path';

export interface NativePrintResult {
    status: 'printed' | 'cancelled';
    pagesPrinted: number;
}

interface NativeAddon {
    printText(content: string): NativePrintResult;
}

let nativeAddon: NativeAddon | undefined;

function getNativeAddon(): NativeAddon {
    if (!nativeAddon) {
        const addonPath = path.resolve(
            __dirname,
            '../../../build/Release/typewriter_print_native.node'
        );

        nativeAddon = require(addonPath) as NativeAddon;
    }

    return nativeAddon;
}

export function printText(content: string): NativePrintResult {
    return getNativeAddon().printText(content);
}
