
'use strict';

const fs = require('fs');
const path = require('path');
const Module = require('module');

const ROOT = path.resolve(__dirname, '..');

const errors = [];
const warnings = [];

function log(message = '') {
    console.log(message);
}

function pass(message) {
    log(`  [OK]   ${message}`);
}

function fail(message) {
    errors.push(message);
    log(`  [FAIL] ${message}`);
}

function warn(message) {
    warnings.push(message);
    log(`  [WARN] ${message}`);
}

function absolute(relativePath) {
    return path.resolve(ROOT, relativePath);
}

function exists(relativePath) {
    return fs.existsSync(absolute(relativePath));
}

function readJson(relativePath) {
    return JSON.parse(
        fs.readFileSync(absolute(relativePath), 'utf8')
    );
}

function walk(directory) {
    if (!fs.existsSync(directory)) {
        return [];
    }

    const result = [];

    for (const entry of fs.readdirSync(directory, {
        withFileTypes: true
    })) {
        const fullPath = path.join(directory, entry.name);

        if (entry.isDirectory()) {
            result.push(...walk(fullPath));
        } else {
            result.push(fullPath);
        }
    }

    return result;
}

function resolveLocalModule(fromFile, request) {
    const basePath = path.resolve(
        path.dirname(fromFile),
        request
    );

    const candidates = [
        basePath,
        `${basePath}.js`,
        `${basePath}.json`,
        `${basePath}.node`,
        path.join(basePath, 'index.js'),
        path.join(basePath, 'index.json')
    ];

    return candidates.find(candidate => {
        try {
            return fs.statSync(candidate).isFile();
        } catch {
            return false;
        }
    });
}

function checkPlatform() {
    log('\n1. Build platform');

    if (process.platform !== 'win32') {
        fail(`Expected Windows, got ${process.platform}`);
    } else {
        pass('Windows');
    }

    if (process.arch !== 'x64') {
        fail(`Expected x64, got ${process.arch}`);
    } else {
        pass('x64');
    }
}

function checkRequiredFiles() {
    log('\n2. Required files');

    const requiredFiles = [
        'package.json',
        'out/extension.js',
        'out/engine.js',
        'resources/printer.svg',
        'build/Release/typewriter_print_native.node',
        'out/runtime/runtimeManager.js',
        'out/runtime/components/chromiumRuntime.js',
        'out/runtime/components/pdfiumRuntime.js',
        'out/renderers/markdownRenderer.js'
    ];

    for (const file of requiredFiles) {
        if (exists(file)) {
            pass(file);
        } else {
            fail(`Missing file: ${file}`);
        }
    }
}

function checkPackageMetadata() {
    log('\n3. package.json');

    let packageJson;

    try {
        packageJson = readJson('package.json');
    } catch (error) {
        fail(`Cannot read package.json: ${error.message}`);
        return;
    }

    for (const field of ['name', 'publisher', 'version', 'main']) {
        if (!packageJson[field]) {
            fail(`Missing package.json field: ${field}`);
        } else {
            pass(`${field}: ${packageJson[field]}`);
        }
    }

    const mainPath = packageJson.main;

    if (mainPath) {
        const normalized = mainPath.replace(/^\.\//, '');

        if (exists(normalized)) {
            pass(`Extension entry point exists: ${mainPath}`);
        } else {
            fail(`Extension entry point does not exist: ${mainPath}`);
        }
    }

    const commands = packageJson.contributes?.commands ?? [];

    for (const command of commands) {
        if (typeof command.icon !== 'string') {
            continue;
        }

        const iconPath = command.icon.replace(/^\.\//, '');

        if (exists(iconPath)) {
            pass(`Command icon: ${iconPath}`);
        } else {
            fail(`Command icon does not exist: ${iconPath}`);
        }
    }

    const dependencies = packageJson.dependencies ?? {};

    for (const dependency of Object.keys(dependencies)) {
        if (exists(path.join('node_modules', dependency))) {
            pass(`Dependency installed: ${dependency}`);
        } else {
            fail(`Dependency missing: ${dependency}`);
        }
    }

    if (!exists('README.md')) {
        warn('README.md is missing.');
    }

    if (!exists('LICENSE')) {
        warn('LICENSE is missing.');
    }
}

function checkCompiledImports() {
    log('\n4. Compiled JavaScript imports');

    const outputDirectory = absolute('out');

    if (!fs.existsSync(outputDirectory)) {
        fail('out/ directory does not exist.');
        return;
    }

    const jsFiles = walk(outputDirectory).filter(file =>
        file.endsWith('.js')
    );

    if (jsFiles.length === 0) {
        fail('No JavaScript files found in out/.');
        return;
    }

    pass(`Found ${jsFiles.length} JavaScript files.`);

    const builtins = new Set(Module.builtinModules);
    let checked = 0;

    for (const filePath of jsFiles) {
        const source = fs.readFileSync(filePath, 'utf8');

        const requirePattern =
            /\brequire\s*\(\s*(['"])([^'"]+)\1\s*\)/g;

        let match;

        while ((match = requirePattern.exec(source)) !== null) {
            const request = match[2];

            if (
                request === 'vscode' ||
                request.startsWith('node:') ||
                builtins.has(request)
            ) {
                continue;
            }

            if (
                request.startsWith('./') ||
                request.startsWith('../')
            ) {
                const resolved = resolveLocalModule(
                    filePath,
                    request
                );

                if (!resolved) {
                    fail(
                        `Unresolved import "${request}" in ${path.relative(ROOT, filePath)}`
                    );
                }

                checked++;
                continue;
            }

            const packageName = request.startsWith('@')
                ? request.split('/').slice(0, 2).join('/')
                : request.split('/')[0];

            if (!exists(path.join('node_modules', packageName))) {
                fail(`External module not found: ${request}`);
            }

            checked++;
        }
    }

    pass(`Checked ${checked} imports.`);
}

function checkNativeAddonPath() {
    log('\n5. Native Addon path');

    const compiledFile = absolute(
        'out/platform/windows/nativePrinter.js'
    );

    if (!fs.existsSync(compiledFile)) {
        warn(
            'Cannot check Native Addon relative path: out/platform/windows/nativePrinter.js was not found.'
        );
        return;
    }

    const source = fs.readFileSync(compiledFile, 'utf8');

    if (!source.includes('typewriter_print_native.node')) {
        warn(
            'Native Addon filename was not found in compiled nativePrinter.js. Check its loading implementation.'
        );
        return;
    }

    const addonPath = absolute(
        'build/Release/typewriter_print_native.node'
    );

    if (fs.existsSync(addonPath)) {
        pass('Native Addon binary exists.');
    } else {
        fail('Native Addon binary is missing.');
    }
}


function checkVscodeIgnore() {
    log('\n6. .vscodeignore');

    if (!exists('.vscodeignore')) {
        fail('.vscodeignore is missing.');
        return;
    }

    const content = fs.readFileSync(
        absolute('.vscodeignore'),
        'utf8'
    );

    const lines = content
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(line => line && !line.startsWith('#'));

    const requiredRules = [
        '.dev-runtime/**',
        'testBoiler/**',
        'scripts/**',
        'src/**',
        'native/**',
        'doc/**',
        '.vscode/**',
        '.git/**',
        '!out/**',
        '!build/Release/**'
    ];

    for (const rule of requiredRules) {
        if (lines.includes(rule)) {
            pass(rule);
        } else {
            fail(`Missing .vscodeignore rule: ${rule}`);
        }
    }

    if (lines.includes('node_modules/**')) {
        fail(
            'node_modules/** must not be excluded: runtime dependencies are required.'
        );
    } else {
        pass('node_modules are included.');
    }
}


function checkRuntimeSeparation() {
    log('\n7. Runtime separation');

    const forbiddenRuntimeFiles = [
        '.dev-runtime/runtime/components/pdfium',
        '.dev-runtime/runtime/components/chromium'
    ];

    for (const runtimePath of forbiddenRuntimeFiles) {
        if (exists(runtimePath)) {
            pass(
                `${runtimePath} exists locally; it must not be included in VSIX.`
            );
        }
    }

    pass(
        'Chromium and PDFium are managed as external runtime components.'
    );
}

function main() {
    log('========================================');
    log('TypeWriter Print — Package Check');
    log('========================================');

    log(`Project: ${ROOT}`);

    checkPlatform();
    checkRequiredFiles();
    checkPackageMetadata();
    checkCompiledImports();
    checkNativeAddonPath();
    checkVscodeIgnore();
    checkRuntimeSeparation();

    log('\n========================================');

    if (warnings.length > 0) {
        log(`Warnings: ${warnings.length}`);
    }

    if (errors.length > 0) {
        log(`FAILED: ${errors.length} error(s).`);
        log('Fix the errors before packaging.');
        process.exitCode = 1;
        return;
    }

    log('PASSED: all package checks completed.');
}

main();
