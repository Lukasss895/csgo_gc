// Ukladanie config/inventory do databazy cez HTTP (len Windows).
// Zamerne nevola Platform::Print: ten cita config a vznikla by rekurzia.
#include <winhttp.h>
#include "db_settings.h"
#pragma comment(lib, "winhttp.lib")
#pragma comment(lib, "advapi32.lib")

static const wchar_t *DbKind(const char *path)
{
    const char *name = strrchr(path, '/');
    name = name ? name + 1 : path;
    if (!strcmp(name, "config.txt")) return L"config";
    if (!strcmp(name, "inventory.txt")) return L"inventory";
    return nullptr;
}

// Account ID prihlaseneho Steam uctu (0 = ziadny, napr. dedicated server)
static DWORD DbAccountId()
{
    DWORD id = 0;
    DWORD size = sizeof(id);
    RegGetValueW(HKEY_CURRENT_USER, L"Software\\Valve\\Steam\\ActiveProcess",
        L"ActiveUser", RRF_RT_REG_DWORD, nullptr, &id, &size);
    return id;
}

// Vrati HTTP status, 0 ak sa server neda dosiahnut
static DWORD DbRequest(const wchar_t *method, const wchar_t *kind,
    const std::string &body, std::string *response)
{
    DWORD status = 0;
    std::wstring url = L"/data/" + std::to_wstring(DbAccountId()) + L"/" + kind;
    std::wstring headers = std::wstring{ L"X-Token: " } + GC_DB_TOKEN;

    HINTERNET session = WinHttpOpen(L"csgo_gc", WINHTTP_ACCESS_TYPE_NO_PROXY,
        WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
    HINTERNET connection = session ? WinHttpConnect(session, GC_DB_HOST, GC_DB_PORT, 0) : nullptr;
    HINTERNET request = connection ? WinHttpOpenRequest(connection, method, url.c_str(),
        nullptr, WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, 0) : nullptr;

    if (request)
    {
        WinHttpSetTimeouts(request, 3000, 3000, 5000, 5000);
        DWORD length = static_cast<DWORD>(body.size());
        if (WinHttpSendRequest(request, headers.c_str(), static_cast<DWORD>(-1),
                length ? const_cast<char *>(body.data()) : WINHTTP_NO_REQUEST_DATA, length, length, 0)
            && WinHttpReceiveResponse(request, nullptr))
        {
            DWORD size = sizeof(status);
            WinHttpQueryHeaders(request, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                WINHTTP_HEADER_NAME_BY_INDEX, &status, &size, WINHTTP_NO_HEADER_INDEX);

            char chunk[8192];
            DWORD read = 0;
            while (true)
            {
                if (!WinHttpReadData(request, chunk, sizeof(chunk), &read))
                {
                    status = 0; // neuplna odpoved, nepouzit
                    break;
                }
                if (!read) break;
                if (response) response->append(chunk, read);
            }
        }
        WinHttpCloseHandle(request);
    }

    if (status != 200 && status != 404)
    {
        if (FILE *log = fopen("GOCR_GC/db_error.log", "a"))
        {
            fprintf(log, "%ls %ls: status %lu, win32 error %lu\n", method, kind,
                static_cast<unsigned long>(status), static_cast<unsigned long>(GetLastError()));
            fclose(log);
        }
    }

    if (connection) WinHttpCloseHandle(connection);
    if (session) WinHttpCloseHandle(session);
    return status;
}
