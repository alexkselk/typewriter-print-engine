#include <windows.h>
#include <winspool.h>
#include <commdlg.h>
#include <node_api.h>

#include <algorithm>
#include <climits>
#include <string>
#include <vector>

struct PrintResult {
    bool cancelled = false;
    int pagesPrinted = 0;
};

static std::string WideToUtf8(const std::wstring& value) {
    if (value.empty()) {
        return {};
    }

    int length = WideCharToMultiByte(
        CP_UTF8,
        0,
        value.data(),
        static_cast<int>(value.size()),
        nullptr,
        0,
        nullptr,
        nullptr
    );

    if (length <= 0) {
        return {};
    }

    std::string result(length, '\0');

    WideCharToMultiByte(
        CP_UTF8,
        0,
        value.data(),
        static_cast<int>(value.size()),
        result.data(),
        length,
        nullptr,
        nullptr
    );

    return result;
}

static std::wstring GetWindowsError(DWORD errorCode) {
    wchar_t buffer[512] = {};

    FormatMessageW(
        FORMAT_MESSAGE_FROM_SYSTEM | FORMAT_MESSAGE_IGNORE_INSERTS,
        nullptr,
        errorCode,
        MAKELANGID(LANG_NEUTRAL, SUBLANG_DEFAULT),
        buffer,
        static_cast<DWORD>(sizeof(buffer) / sizeof(buffer[0])),
        nullptr
    );

    return buffer;
}

static void FreePrintDialogResources(PRINTDLGW& dialog) {
    if (dialog.hDC) {
        DeleteDC(dialog.hDC);
        dialog.hDC = nullptr;
    }

    if (dialog.hDevMode) {
        GlobalFree(dialog.hDevMode);
        dialog.hDevMode = nullptr;
    }

    if (dialog.hDevNames) {
        GlobalFree(dialog.hDevNames);
        dialog.hDevNames = nullptr;
    }
}

static std::vector<std::wstring> WrapLine(
    HDC hdc,
    const std::wstring& line,
    int maxWidth
) {
    if (line.empty()) {
        return { L"" };
    }

    std::vector<std::wstring> result;
    size_t offset = 0;

    while (offset < line.size()) {
        const int remaining = static_cast<int>(line.size() - offset);

        int fit = 0;
        SIZE extent = {};

        GetTextExtentExPointW(
            hdc,
            line.c_str() + offset,
            remaining,
            maxWidth,
            &fit,
            nullptr,
            &extent
        );

        if (fit <= 0) {
            fit = 1;
        }

        if (fit < remaining) {
            int breakAt = fit;

            while (
                breakAt > 0 &&
                line[offset + breakAt - 1] != L' ' &&
                line[offset + breakAt - 1] != L'\t'
            ) {
                --breakAt;
            }

            if (breakAt > 0) {
                fit = breakAt;
            }
        }

        // Do not split a UTF-16 surrogate pair.
        if (
            offset + fit < line.size() &&
            fit > 0 &&
            line[offset + fit - 1] >= 0xD800 &&
            line[offset + fit - 1] <= 0xDBFF &&
            line[offset + fit] >= 0xDC00 &&
            line[offset + fit] <= 0xDFFF
        ) {
            ++fit;
        }

        result.push_back(line.substr(offset, fit));
        offset += fit;

        // Skip spaces at the beginning of a wrapped continuation.
        while (
            offset < line.size() &&
            (line[offset] == L' ' || line[offset] == L'\t')
        ) {
            ++offset;
        }
    }

    return result;
}

static std::vector<std::wstring> SplitLines(
    const std::wstring& text
) {
    std::vector<std::wstring> lines;
    std::wstring current;

    for (size_t i = 0; i < text.size(); ++i) {
        const wchar_t ch = text[i];

        if (ch == L'\r' || ch == L'\n') {
            if (
                ch == L'\r' &&
                i + 1 < text.size() &&
                text[i + 1] == L'\n'
            ) {
                ++i;
            }

            lines.push_back(current);
            current.clear();
            continue;
        }

        if (ch == L'\t') {
            current += L"    ";
            continue;
        }

        current += ch;
    }

    lines.push_back(current);
    return lines;
}

static bool PrintDocument(
    const std::wstring& text,
    PrintResult& result,
    DWORD& errorCode
) {
    PRINTDLGW dialog = {};
    dialog.lStructSize = sizeof(dialog);
    dialog.hwndOwner = GetActiveWindow();
    dialog.Flags =
        PD_RETURNDC |
        PD_USEDEVMODECOPIESANDCOLLATE |
        PD_NOPAGENUMS |
        PD_NOSELECTION;

    if (!PrintDlgW(&dialog)) {
        const DWORD dialogError = CommDlgExtendedError();

        FreePrintDialogResources(dialog);

        if (dialogError == 0) {
            result.cancelled = true;
            return true;
        }

        errorCode = dialogError;
        return false;
    }

    HDC hdc = dialog.hDC;

    if (!hdc) {
        errorCode = GetLastError();
        FreePrintDialogResources(dialog);
        return false;
    }

    const int dpiX = GetDeviceCaps(hdc, LOGPIXELSX);
    const int dpiY = GetDeviceCaps(hdc, LOGPIXELSY);
    const int printableWidth = GetDeviceCaps(hdc, HORZRES);
    const int printableHeight = GetDeviceCaps(hdc, VERTRES);

    if (
        dpiX <= 0 ||
        dpiY <= 0 ||
        printableWidth <= 0 ||
        printableHeight <= 0
    ) {
        errorCode = GetLastError();
        FreePrintDialogResources(dialog);
        return false;
    }

    const int marginX = dpiX / 2;
    const int marginY = dpiY / 2;

    const int left = marginX;
    const int top = marginY;
    const int right = printableWidth - marginX;
    const int bottom = printableHeight - marginY;
    const int textWidth = right - left;

    HFONT font = CreateFontW(
        -MulDiv(10, dpiY, 72),
        0,
        0,
        0,
        FW_NORMAL,
        FALSE,
        FALSE,
        FALSE,
        DEFAULT_CHARSET,
        OUT_DEFAULT_PRECIS,
        CLIP_DEFAULT_PRECIS,
        CLEARTYPE_QUALITY,
        FIXED_PITCH | FF_MODERN,
        L"Consolas"
    );

    if (!font) {
        errorCode = GetLastError();
        FreePrintDialogResources(dialog);
        return false;
    }

    HGDIOBJ previousFont = SelectObject(hdc, font);

    TEXTMETRICW metrics = {};

    if (!GetTextMetricsW(hdc, &metrics)) {
        errorCode = GetLastError();

        SelectObject(hdc, previousFont);
        DeleteObject(font);
        FreePrintDialogResources(dialog);

        return false;
    }

    const int lineHeight =
        metrics.tmHeight + metrics.tmExternalLeading + 2;

    SetBkMode(hdc, TRANSPARENT);
    SetTextColor(hdc, RGB(0, 0, 0));

    DOCINFOW documentInfo = {};
    documentInfo.cbSize = sizeof(documentInfo);
    documentInfo.lpszDocName = L"TypeWriter Print";

    const int documentId = StartDocW(hdc, &documentInfo);

    if (documentId <= 0) {
        errorCode = GetLastError();

        SelectObject(hdc, previousFont);
        DeleteObject(font);
        FreePrintDialogResources(dialog);

        return false;
    }

    bool pageStarted = false;
    bool success = true;
    int y = top;

    auto startPage = [&]() -> bool {
        if (StartPage(hdc) <= 0) {
            errorCode = GetLastError();
            return false;
        }

        pageStarted = true;
        ++result.pagesPrinted;
        y = top;

        return true;
    };

    auto finishPage = [&]() -> bool {
        if (!pageStarted) {
            return true;
        }

        if (EndPage(hdc) <= 0) {
            errorCode = GetLastError();
            return false;
        }

        pageStarted = false;
        return true;
    };

    if (!startPage()) {
        success = false;
    }

    const std::vector<std::wstring> logicalLines = SplitLines(text);

    for (const auto& logicalLine : logicalLines) {
        if (!success) {
            break;
        }

        const std::vector<std::wstring> wrappedLines =
            WrapLine(hdc, logicalLine, textWidth);

        for (const auto& line : wrappedLines) {
            if (y + lineHeight > bottom) {
                if (!finishPage() || !startPage()) {
                    success = false;
                    break;
                }
            }

            if (!line.empty()) {
                if (!TextOutW(
                    hdc,
                    left,
                    y,
                    line.c_str(),
                    static_cast<int>(line.size())
                )) {
                    errorCode = GetLastError();
                    success = false;
                    break;
                }
            }

            y += lineHeight;
        }
    }

    if (success && !finishPage()) {
        success = false;
    }

    if (success) {
        if (EndDoc(hdc) <= 0) {
            errorCode = GetLastError();
            success = false;
        }
    }

    if (!success) {
        AbortDoc(hdc);
    }

    SelectObject(hdc, previousFont);
    DeleteObject(font);
    FreePrintDialogResources(dialog);

    return success;
}

static napi_value GetPrinters(napi_env env, napi_callback_info) {
    DWORD needed = 0;
    DWORD returned = 0;

    EnumPrintersW(
        PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS,
        nullptr,
        2,
        nullptr,
        0,
        &needed,
        &returned
    );

    napi_value result;
    napi_create_array(env, &result);

    if (needed == 0) {
        return result;
    }

    std::vector<unsigned char> buffer(needed);

    if (!EnumPrintersW(
        PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS,
        nullptr,
        2,
        buffer.data(),
        needed,
        &needed,
        &returned
    )) {
        napi_throw_error(env, nullptr, "EnumPrintersW failed");
        return nullptr;
    }

    auto printers =
        reinterpret_cast<PRINTER_INFO_2W*>(buffer.data());

    for (DWORD i = 0; i < returned; ++i) {
        napi_value name;

        napi_create_string_utf16(
            env,
            reinterpret_cast<const char16_t*>(
                printers[i].pPrinterName
            ),
            NAPI_AUTO_LENGTH,
            &name
        );

        napi_set_element(env, result, i, name);
    }

    return result;
}

static napi_value PrintTextCallback(
    napi_env env,
    napi_callback_info info
) {
    size_t argc = 1;
    napi_value argv[1];

    napi_get_cb_info(
        env,
        info,
        &argc,
        argv,
        nullptr,
        nullptr
    );

    if (argc < 1) {
        napi_throw_type_error(
            env,
            nullptr,
            "printText requires a text argument."
        );
        return nullptr;
    }

    napi_valuetype valueType;

    napi_typeof(env, argv[0], &valueType);

    if (valueType != napi_string) {
        napi_throw_type_error(
            env,
            nullptr,
            "printText argument must be a string."
        );
        return nullptr;
    }

    size_t utf8Length = 0;

    napi_get_value_string_utf8(
        env,
        argv[0],
        nullptr,
        0,
        &utf8Length
    );

    if (utf8Length > static_cast<size_t>(INT_MAX)) {
        napi_throw_range_error(
            env,
            nullptr,
            "Document is too large."
        );
        return nullptr;
    }

    std::string utf8(utf8Length + 1, '\0');

    size_t written = 0;

    napi_get_value_string_utf8(
        env,
        argv[0],
        utf8.data(),
        utf8.size(),
        &written
    );

    utf8.resize(written);

    const int wideLength = MultiByteToWideChar(
        CP_UTF8,
        MB_ERR_INVALID_CHARS,
        utf8.data(),
        static_cast<int>(utf8.size()),
        nullptr,
        0
    );

    if (wideLength <= 0 && !utf8.empty()) {
        napi_throw_error(
            env,
            nullptr,
            "Could not convert document from UTF-8."
        );
        return nullptr;
    }

    std::wstring wide(
        static_cast<size_t>(wideLength),
        L'\0'
    );

    if (wideLength > 0) {
        MultiByteToWideChar(
            CP_UTF8,
            MB_ERR_INVALID_CHARS,
            utf8.data(),
            static_cast<int>(utf8.size()),
            wide.data(),
            wideLength
        );
    }

    PrintResult printResult;
    DWORD errorCode = 0;

    if (!PrintDocument(wide, printResult, errorCode)) {
        const std::wstring windowsMessage =
            GetWindowsError(errorCode);

        const std::string message =
            "Windows printing failed. Error " +
            std::to_string(errorCode) +
            ": " +
            WideToUtf8(windowsMessage);

        napi_throw_error(env, nullptr, message.c_str());
        return nullptr;
    }

    napi_value result;
    napi_create_object(env, &result);

    napi_value status;
    napi_create_string_utf8(
        env,
        printResult.cancelled ? "cancelled" : "printed",
        NAPI_AUTO_LENGTH,
        &status
    );

    napi_set_named_property(env, result, "status", status);

    napi_value pages;
    napi_create_int32(
        env,
        printResult.pagesPrinted,
        &pages
    );

    napi_set_named_property(env, result, "pagesPrinted", pages);

    return result;
}

static napi_value Init(napi_env env, napi_value exports) {
    napi_value getPrintersFunction;

    napi_create_function(
        env,
        "getPrinters",
        NAPI_AUTO_LENGTH,
        GetPrinters,
        nullptr,
        &getPrintersFunction
    );

    napi_set_named_property(
        env,
        exports,
        "getPrinters",
        getPrintersFunction
    );

    napi_value printTextFunction;

    napi_create_function(
        env,
        "printText",
        NAPI_AUTO_LENGTH,
        PrintTextCallback,
        nullptr,
        &printTextFunction
    );

    napi_set_named_property(
        env,
        exports,
        "printText",
        printTextFunction
    );

    return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)