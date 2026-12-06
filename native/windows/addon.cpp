
#include <windows.h>
#include <winspool.h>
#include <node_api.h>

#include <climits>
#include <string>
#include <vector>

struct PrintResult {
    int pagesPrinted = 0;
};

static std::string WideToUtf8(const std::wstring& value) {
    if (value.empty()) {
        return {};
    }

    int length = WideCharToMultiByte(
        CP_UTF8, 0, value.data(),
        static_cast<int>(value.size()),
        nullptr, 0, nullptr, nullptr
    );

    if (length <= 0) {
        return {};
    }

    std::string result(length, '\0');

    WideCharToMultiByte(
        CP_UTF8, 0, value.data(),
        static_cast<int>(value.size()),
        result.data(), length, nullptr, nullptr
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
        512,
        nullptr
    );

    return buffer;
}

static bool GetDefaultPrinterName(
    std::wstring& printerName,
    DWORD& errorCode
) {
    DWORD size = 0;

    GetDefaultPrinterW(nullptr, &size);

    if (size == 0) {
        errorCode = GetLastError();
        return false;
    }

    std::vector<wchar_t> buffer(size);

    if (!GetDefaultPrinterW(buffer.data(), &size)) {
        errorCode = GetLastError();
        return false;
    }

    printerName = buffer.data();

    if (printerName.empty()) {
        errorCode = ERROR_PRINTER_NOT_FOUND;
        return false;
    }

    return true;
}

static bool GetStringArgument(
    napi_env env,
    napi_value value,
    std::wstring& result
) {
    napi_valuetype type;

    if (napi_typeof(env, value, &type) != napi_ok ||
        type != napi_string) {
        return false;
    }

    size_t length = 0;

    napi_get_value_string_utf16(
        env, value, nullptr, 0, &length
    );

    std::vector<char16_t> buffer(length + 1);

    size_t written = 0;

    napi_get_value_string_utf16(
        env,
        value,
        buffer.data(),
        buffer.size(),
        &written
    );

    result.assign(
        reinterpret_cast<const wchar_t*>(buffer.data()),
        written
    );

    return true;
}

static std::vector<std::wstring> SplitLines(
    const std::wstring& text
) {
    std::vector<std::wstring> lines;
    std::wstring current;

    for (size_t i = 0; i < text.size(); ++i) {
        wchar_t ch = text[i];

        if (ch == L'\r' || ch == L'\n') {
            if (ch == L'\r' &&
                i + 1 < text.size() &&
                text[i + 1] == L'\n') {
                ++i;
            }

            lines.push_back(current);
            current.clear();
        } else if (ch == L'\t') {
            current += L"    ";
        } else {
            current += ch;
        }
    }

    lines.push_back(current);
    return lines;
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
        int remaining = static_cast<int>(line.size() - offset);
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

        while (
            offset < line.size() &&
            (line[offset] == L' ' || line[offset] == L'\t')
        ) {
            ++offset;
        }
    }

    return result;
}

static bool PrintDocument(
    const std::wstring& text,
    const std::wstring& requestedPrinter,
    PrintResult& result,
    DWORD& errorCode
) {
    std::wstring printerName = requestedPrinter;

    if (printerName.empty()) {
        if (!GetDefaultPrinterName(printerName, errorCode)) {
            return false;
        }
    }

    HDC hdc = CreateDCW(
        L"WINSPOOL",
        printerName.c_str(),
        nullptr,
        nullptr
    );

    if (!hdc) {
        errorCode = GetLastError();
        return false;
    }

    const int dpiX = GetDeviceCaps(hdc, LOGPIXELSX);
    const int dpiY = GetDeviceCaps(hdc, LOGPIXELSY);
    const int printableWidth = GetDeviceCaps(hdc, HORZRES);
    const int printableHeight = GetDeviceCaps(hdc, VERTRES);

    if (dpiX <= 0 || dpiY <= 0 ||
        printableWidth <= 0 || printableHeight <= 0) {
        errorCode = GetLastError();
        DeleteDC(hdc);
        return false;
    }

    const int marginX = dpiX / 2;
    const int marginY = dpiY / 2;
    const int left = marginX;
    const int top = marginY;
    const int bottom = printableHeight - marginY;
    const int textWidth = printableWidth - 2 * marginX;

    HFONT font = CreateFontW(
        -MulDiv(10, dpiY, 72),
        0, 0, 0,
        FW_NORMAL,
        FALSE, FALSE, FALSE,
        DEFAULT_CHARSET,
        OUT_DEFAULT_PRECIS,
        CLIP_DEFAULT_PRECIS,
        CLEARTYPE_QUALITY,
        FIXED_PITCH | FF_MODERN,
        L"Consolas"
    );

    if (!font) {
        errorCode = GetLastError();
        DeleteDC(hdc);
        return false;
    }

    HGDIOBJ previousFont = SelectObject(hdc, font);

    TEXTMETRICW metrics = {};

    if (!GetTextMetricsW(hdc, &metrics)) {
        errorCode = GetLastError();
        SelectObject(hdc, previousFont);
        DeleteObject(font);
        DeleteDC(hdc);
        return false;
    }

    const int lineHeight =
        metrics.tmHeight + metrics.tmExternalLeading + 2;

    SetBkMode(hdc, TRANSPARENT);
    SetTextColor(hdc, RGB(0, 0, 0));

    DOCINFOW documentInfo = {};
    documentInfo.cbSize = sizeof(documentInfo);
    documentInfo.lpszDocName = L"TypeWriter Print";

    if (StartDocW(hdc, &documentInfo) <= 0) {
        errorCode = GetLastError();
        SelectObject(hdc, previousFont);
        DeleteObject(font);
        DeleteDC(hdc);
        return false;
    }

    bool success = true;
    bool pageStarted = false;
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

    const auto logicalLines = SplitLines(text);

    for (const auto& logicalLine : logicalLines) {
        if (!success) {
            break;
        }

        const auto wrappedLines =
            WrapLine(hdc, logicalLine, textWidth);

        for (const auto& line : wrappedLines) {
            if (y + lineHeight > bottom) {
                if (!finishPage() || !startPage()) {
                    success = false;
                    break;
                }
            }

            if (!line.empty() &&
                !TextOutW(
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

            y += lineHeight;
        }
    }

    if (success && !finishPage()) {
        success = false;
    }

    if (success && EndDoc(hdc) <= 0) {
        errorCode = GetLastError();
        success = false;
    }

    if (!success) {
        AbortDoc(hdc);
    }

    SelectObject(hdc, previousFont);
    DeleteObject(font);
    DeleteDC(hdc);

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
    size_t argc = 2;
    napi_value argv[2] = {};

    napi_get_cb_info(
        env, info, &argc, argv, nullptr, nullptr
    );

    if (argc < 1) {
        napi_throw_type_error(
            env, nullptr,
            "printText requires a text argument."
        );
        return nullptr;
    }

    std::wstring text;
    std::wstring printerName;

    if (!GetStringArgument(env, argv[0], text)) {
        napi_throw_type_error(
            env, nullptr,
            "Document content must be a string."
        );
        return nullptr;
    }

    if (argc >= 2 && !GetStringArgument(env, argv[1], printerName)) {
        napi_throw_type_error(
            env, nullptr,
            "Printer name must be a string."
        );
        return nullptr;
    }

    PrintResult printResult;
    DWORD errorCode = 0;

    if (!PrintDocument(
        text,
        printerName,
        printResult,
        errorCode
    )) {
        const std::string message =
            "Windows printing failed. Error " +
            std::to_string(errorCode) +
            ": " +
            WideToUtf8(GetWindowsError(errorCode));

        napi_throw_error(env, nullptr, message.c_str());
        return nullptr;
    }

    napi_value result;
    napi_create_object(env, &result);

    napi_value status;
    napi_create_string_utf8(
        env, "printed", NAPI_AUTO_LENGTH, &status
    );

    napi_set_named_property(env, result, "status", status);

    napi_value pages;
    napi_create_int32(
        env, printResult.pagesPrinted, &pages
    );

    napi_set_named_property(
        env, result, "pagesPrinted", pages
    );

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
        env, exports, "getPrinters", getPrintersFunction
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
        env, exports, "printText", printTextFunction
    );

    return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
