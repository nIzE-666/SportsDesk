#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif
#ifndef COBJMACROS
#define COBJMACROS
#endif

#include <windows.h>
#include <objbase.h>
#include <shobjidl.h>
#include <commdlg.h>
#include <shellapi.h>
#include <winhttp.h>
#include <wincrypt.h>
#include <bcrypt.h>
#include <mmsystem.h>
#include <wincodec.h>

#include <limits.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifndef WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_2
#define WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_2 0x00000800u
#endif

#ifndef WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_3
#define WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_3 0x00002000u
#endif

#ifndef WINHTTP_DECOMPRESSION_FLAG_GZIP
#define WINHTTP_DECOMPRESSION_FLAG_GZIP 0x00000001u
#endif

#ifndef WINHTTP_DECOMPRESSION_FLAG_DEFLATE
#define WINHTTP_DECOMPRESSION_FLAG_DEFLATE 0x00000002u
#endif

#ifndef WINHTTP_DECOMPRESSION_FLAG_ALL
#define WINHTTP_DECOMPRESSION_FLAG_ALL (WINHTTP_DECOMPRESSION_FLAG_GZIP | WINHTTP_DECOMPRESSION_FLAG_DEFLATE)
#endif

#ifndef WINHTTP_OPTION_DECOMPRESSION
#define WINHTTP_OPTION_DECOMPRESSION 118u
#endif

#ifndef WINHTTP_OPTION_REDIRECT_POLICY
#define WINHTTP_OPTION_REDIRECT_POLICY 88u
#endif

#ifndef WINHTTP_OPTION_REDIRECT_POLICY_NEVER
#define WINHTTP_OPTION_REDIRECT_POLICY_NEVER 0u
#endif

/* ========================================================================= */
/* ABI Version                                                               */
/* ========================================================================= */

uint32_t sd_win32_abi_version(void) {
    return 1u;
}

/* ========================================================================= */
/* Opaque Result Token Store (64 slots, SRWLOCK, monotonic u64 tokens)       */
/* ========================================================================= */

#define SD_TOKEN_SLOTS 64u

typedef struct {
    uint64_t token;
    uint8_t *data;
    size_t len;
    bool sensitive;
} SdTokenSlot;

static SRWLOCK g_tok_lock = SRWLOCK_INIT;
static SdTokenSlot g_tok_slots[SD_TOKEN_SLOTS];
static uint64_t g_tok_next = 1u;

static uint64_t sd_tok_store(uint8_t *owned_data, size_t data_len, bool sensitive) {
    uint64_t assigned = 0u;
    AcquireSRWLockExclusive(&g_tok_lock);
    for (size_t idx = 0u; idx < SD_TOKEN_SLOTS; ++idx) {
        if (g_tok_slots[idx].token == 0u) {
            uint64_t next_id = g_tok_next++;
            if (next_id == 0u) {
                next_id = g_tok_next++;
            }
            g_tok_slots[idx].token = next_id;
            g_tok_slots[idx].data = owned_data;
            g_tok_slots[idx].len = data_len;
            g_tok_slots[idx].sensitive = sensitive;
            assigned = next_id;
            break;
        }
    }
    ReleaseSRWLockExclusive(&g_tok_lock);
    if (assigned == 0u && owned_data != NULL) {
        if (sensitive && data_len > 0u) {
            SecureZeroMemory(owned_data, data_len);
        }
        free(owned_data);
    }
    return assigned;
}

uint64_t sd_win32_buf_len(uint64_t tok) {
    if (tok == 0u) {
        return 0u;
    }
    uint64_t found_len = 0u;
    AcquireSRWLockShared(&g_tok_lock);
    for (size_t idx = 0u; idx < SD_TOKEN_SLOTS; ++idx) {
        if (g_tok_slots[idx].token == tok) {
            found_len = (uint64_t)g_tok_slots[idx].len;
            break;
        }
    }
    ReleaseSRWLockShared(&g_tok_lock);
    return found_len;
}

uint64_t sd_win32_buf_copy(uint64_t tok, uint8_t *dst, size_t dst_len) {
    if (tok == 0u || dst == NULL || dst_len == 0u) {
        return 0u;
    }
    uint64_t copied = 0u;
    AcquireSRWLockShared(&g_tok_lock);
    for (size_t idx = 0u; idx < SD_TOKEN_SLOTS; ++idx) {
        if (g_tok_slots[idx].token == tok) {
            size_t avail = g_tok_slots[idx].len;
            size_t to_copy = avail < dst_len ? avail : dst_len;
            if (to_copy > 0u && g_tok_slots[idx].data != NULL) {
                memcpy(dst, g_tok_slots[idx].data, to_copy);
            }
            copied = (uint64_t)to_copy;
            break;
        }
    }
    ReleaseSRWLockShared(&g_tok_lock);
    return copied;
}

void sd_win32_buf_free(uint64_t tok) {
    if (tok == 0u) {
        return;
    }
    uint8_t *old_data = NULL;
    size_t old_len = 0u;
    bool was_sensitive = false;
    AcquireSRWLockExclusive(&g_tok_lock);
    for (size_t idx = 0u; idx < SD_TOKEN_SLOTS; ++idx) {
        if (g_tok_slots[idx].token == tok) {
            old_data = g_tok_slots[idx].data;
            old_len = g_tok_slots[idx].len;
            was_sensitive = g_tok_slots[idx].sensitive;
            g_tok_slots[idx].token = 0u;
            g_tok_slots[idx].data = NULL;
            g_tok_slots[idx].len = 0u;
            g_tok_slots[idx].sensitive = false;
            break;
        }
    }
    ReleaseSRWLockExclusive(&g_tok_lock);
    if (old_data != NULL) {
        if (was_sensitive && old_len > 0u) {
            SecureZeroMemory(old_data, old_len);
        }
        free(old_data);
    }
}

/* ========================================================================= */
/* UTF-8 / UTF-16 & Hex Helpers                                              */
/* ========================================================================= */

static bool sd_utf8_to_utf16_z(
    const uint8_t *src,
    size_t src_len,
    wchar_t **out_wstr,
    int *out_wlen
) {
    *out_wstr = NULL;
    if (out_wlen != NULL) {
        *out_wlen = 0;
    }
    if (src_len == 0u) {
        wchar_t *empty = (wchar_t *)calloc(1u, sizeof(wchar_t));
        if (empty == NULL) {
            return false;
        }
        *out_wstr = empty;
        return true;
    }
    if (src == NULL || src_len > (size_t)(INT_MAX / 2)) {
        return false;
    }
    if (memchr(src, 0, src_len) != NULL) {
        return false;
    }
    int needed = MultiByteToWideChar(
        CP_UTF8,
        MB_ERR_INVALID_CHARS,
        (const char *)src,
        (int)src_len,
        NULL,
        0
    );
    if (needed <= 0) {
        return false;
    }
    wchar_t *wbuf = (wchar_t *)calloc((size_t)needed + 1u, sizeof(wchar_t));
    if (wbuf == NULL) {
        return false;
    }
    int written = MultiByteToWideChar(
        CP_UTF8,
        MB_ERR_INVALID_CHARS,
        (const char *)src,
        (int)src_len,
        wbuf,
        needed
    );
    if (written != needed) {
        free(wbuf);
        return false;
    }
    wbuf[needed] = L'\0';
    *out_wstr = wbuf;
    if (out_wlen != NULL) {
        *out_wlen = needed;
    }
    return true;
}

static bool sd_utf16_to_utf8_alloc(
    const wchar_t *wsrc,
    int wlen,
    uint8_t **out_utf8,
    size_t *out_len
) {
    *out_utf8 = NULL;
    *out_len = 0u;
    if (wsrc == NULL || wlen == 0) {
        return true;
    }
    int needed = WideCharToMultiByte(
        CP_UTF8,
        WC_ERR_INVALID_CHARS,
        wsrc,
        wlen,
        NULL,
        0,
        NULL,
        NULL
    );
    if (needed <= 0) {
        return false;
    }
    uint8_t *ubuf = (uint8_t *)malloc((size_t)needed);
    if (ubuf == NULL) {
        return false;
    }
    int written = WideCharToMultiByte(
        CP_UTF8,
        WC_ERR_INVALID_CHARS,
        wsrc,
        wlen,
        (char *)ubuf,
        needed,
        NULL,
        NULL
    );
    if (written != needed) {
        SecureZeroMemory(ubuf, (size_t)needed);
        free(ubuf);
        return false;
    }
    *out_utf8 = ubuf;
    *out_len = (size_t)needed;
    return true;
}

static void sd_hex_encode_lower(const uint8_t *src, size_t src_len, uint8_t *dst) {
    static const char k_hex[16] = {
        '0', '1', '2', '3', '4', '5', '6', '7',
        '8', '9', 'a', 'b', 'c', 'd', 'e', 'f'
    };
    for (size_t idx = 0u; idx < src_len; ++idx) {
        uint8_t byte_val = src[idx];
        dst[idx * 2u] = (uint8_t)k_hex[(byte_val >> 4u) & 0x0Fu];
        dst[idx * 2u + 1u] = (uint8_t)k_hex[byte_val & 0x0Fu];
    }
}

static int sd_hex_nibble(uint8_t ch) {
    if (ch >= (uint8_t)'0' && ch <= (uint8_t)'9') {
        return (int)(ch - (uint8_t)'0');
    }
    if (ch >= (uint8_t)'a' && ch <= (uint8_t)'f') {
        return 10 + (int)(ch - (uint8_t)'a');
    }
    if (ch >= (uint8_t)'A' && ch <= (uint8_t)'F') {
        return 10 + (int)(ch - (uint8_t)'A');
    }
    return -1;
}

static bool sd_has_http_scheme_prefix(const uint8_t *url, size_t url_len, bool *out_https) {
    if (out_https != NULL) {
        *out_https = false;
    }
    if (url == NULL) {
        return false;
    }
    if (url_len > 8u) {
        uint8_t c0 = (uint8_t)(url[0] | 0x20u);
        uint8_t c1 = (uint8_t)(url[1] | 0x20u);
        uint8_t c2 = (uint8_t)(url[2] | 0x20u);
        uint8_t c3 = (uint8_t)(url[3] | 0x20u);
        uint8_t c4 = (uint8_t)(url[4] | 0x20u);
        if (c0 == 'h' && c1 == 't' && c2 == 't' && c3 == 'p' && c4 == 's' &&
            url[5] == ':' && url[6] == '/' && url[7] == '/') {
            if (out_https != NULL) {
                *out_https = true;
            }
            return true;
        }
    }
    if (url_len > 7u) {
        uint8_t c0 = (uint8_t)(url[0] | 0x20u);
        uint8_t c1 = (uint8_t)(url[1] | 0x20u);
        uint8_t c2 = (uint8_t)(url[2] | 0x20u);
        uint8_t c3 = (uint8_t)(url[3] | 0x20u);
        if (c0 == 'h' && c1 == 't' && c2 == 't' && c3 == 'p' &&
            url[4] == ':' && url[5] == '/' && url[6] == '/') {
            return true;
        }
    }
    return false;
}

static bool sd_is_ascii_tchar(uint8_t ch) {
    if ((ch >= (uint8_t)'0' && ch <= (uint8_t)'9') ||
        (ch >= (uint8_t)'A' && ch <= (uint8_t)'Z') ||
        (ch >= (uint8_t)'a' && ch <= (uint8_t)'z')) {
        return true;
    }
    switch (ch) {
        case '!': case '#': case '$': case '%': case '&': case '\'':
        case '*': case '+': case '-': case '.': case '^': case '_':
        case '`': case '|': case '~':
            return true;
        default:
            return false;
    }
}

/* ========================================================================= */
/* WinHTTP Client (InitOnceExecuteOnce, Schannel TLS 1.2+1.3, 20s deadline)  */
/* ========================================================================= */

#define SD_HTTP_OK 0
#define SD_HTTP_INVALID_URL 1
#define SD_HTTP_TIMEOUT 2
#define SD_HTTP_NETWORK 3
#define SD_HTTP_BODY_TOO_LARGE 4
#define SD_HTTP_TLS_ERROR 5
#define SD_HTTP_INVALID_HEADER 6

static INIT_ONCE g_http_once = INIT_ONCE_STATIC_INIT;
static HINTERNET g_http_session = NULL;

#define SD_HTTP_MAX_ACTIVE_REQS 32u

typedef struct {
    HINTERNET handle;
    uint64_t gen;
} SdHttpReqSlot;

static SRWLOCK g_http_req_lock = SRWLOCK_INIT;
static SdHttpReqSlot g_http_reqs[SD_HTTP_MAX_ACTIVE_REQS];
static uint64_t g_http_req_next_gen = 1u;
static volatile LONG g_http_aborted = 0L;

static int sd_http_req_track(HINTERNET h_req, uint64_t *out_gen) {
    if (out_gen != NULL) {
        *out_gen = 0u;
    }
    if (h_req == NULL) {
        return -1;
    }
    int assigned_slot = -1;
    uint64_t assigned_gen = 0u;
    AcquireSRWLockExclusive(&g_http_req_lock);
    if (InterlockedCompareExchange(&g_http_aborted, 0L, 0L) != 0L) {
        ReleaseSRWLockExclusive(&g_http_req_lock);
        return -2;
    }
    for (size_t idx = 0u; idx < SD_HTTP_MAX_ACTIVE_REQS; ++idx) {
        if (g_http_reqs[idx].handle == NULL) {
            uint64_t next_gen = g_http_req_next_gen++;
            if (next_gen == 0u) {
                next_gen = g_http_req_next_gen++;
            }
            g_http_reqs[idx].handle = h_req;
            g_http_reqs[idx].gen = next_gen;
            assigned_slot = (int)idx;
            assigned_gen = next_gen;
            break;
        }
    }
    ReleaseSRWLockExclusive(&g_http_req_lock);
    if (out_gen != NULL) {
        *out_gen = assigned_gen;
    }
    return assigned_slot;
}

static void sd_http_req_close_slot(int slot_idx, uint64_t gen, HINTERNET h_req) {
    if (h_req == NULL) {
        return;
    }
    if (slot_idx < 0 || (size_t)slot_idx >= SD_HTTP_MAX_ACTIVE_REQS) {
        (void)WinHttpCloseHandle(h_req);
        return;
    }
    HINTERNET to_close = NULL;
    AcquireSRWLockExclusive(&g_http_req_lock);
    if (g_http_reqs[slot_idx].handle == h_req && g_http_reqs[slot_idx].gen == gen) {
        to_close = g_http_reqs[slot_idx].handle;
        g_http_reqs[slot_idx].handle = NULL;
        g_http_reqs[slot_idx].gen = 0u;
    }
    ReleaseSRWLockExclusive(&g_http_req_lock);
    if (to_close != NULL) {
        (void)WinHttpCloseHandle(to_close);
    }
}

void sd_win32_http_abort_all(void) {
    HINTERNET to_close[SD_HTTP_MAX_ACTIVE_REQS];
    size_t count = 0u;
    AcquireSRWLockExclusive(&g_http_req_lock);
    InterlockedExchange(&g_http_aborted, 1L);
    for (size_t idx = 0u; idx < SD_HTTP_MAX_ACTIVE_REQS; ++idx) {
        if (g_http_reqs[idx].handle != NULL) {
            to_close[count++] = g_http_reqs[idx].handle;
            g_http_reqs[idx].handle = NULL;
            g_http_reqs[idx].gen = 0u;
        }
    }
    ReleaseSRWLockExclusive(&g_http_req_lock);
    for (size_t idx = 0u; idx < count; ++idx) {
        (void)WinHttpCloseHandle(to_close[idx]);
    }
}

static BOOL CALLBACK sd_http_init_session(PINIT_ONCE once, PVOID param, PVOID *ctx) {
    (void)once;
    (void)param;
    (void)ctx;

    HINTERNET sess = WinHttpOpen(
        L"SportsDesk/3.0 (+personal desktop app)",
        WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
        WINHTTP_NO_PROXY_NAME,
        WINHTTP_NO_PROXY_BYPASS,
        0u
    );
    if (sess == NULL) {
        sess = WinHttpOpen(
            L"SportsDesk/3.0 (+personal desktop app)",
            WINHTTP_ACCESS_TYPE_DEFAULT_PROXY,
            WINHTTP_NO_PROXY_NAME,
            WINHTTP_NO_PROXY_BYPASS,
            0u
        );
    }
    if (sess == NULL) {
        return FALSE;
    }

    DWORD decomp = WINHTTP_DECOMPRESSION_FLAG_ALL;
    (void)WinHttpSetOption(sess, WINHTTP_OPTION_DECOMPRESSION, &decomp, sizeof(decomp));

    DWORD protos = WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_2 | WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_3;
    if (!WinHttpSetOption(sess, WINHTTP_OPTION_SECURE_PROTOCOLS, &protos, sizeof(protos))) {
        protos = WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_2;
        (void)WinHttpSetOption(sess, WINHTTP_OPTION_SECURE_PROTOCOLS, &protos, sizeof(protos));
    }

    DWORD redir = WINHTTP_OPTION_REDIRECT_POLICY_NEVER;
    (void)WinHttpSetOption(sess, WINHTTP_OPTION_REDIRECT_POLICY, &redir, sizeof(redir));

    g_http_session = sess;
    return TRUE;
}

static int32_t sd_map_winhttp_error(DWORD err) {
    switch (err) {
        case ERROR_WINHTTP_TIMEOUT:
            return SD_HTTP_TIMEOUT;
        case ERROR_WINHTTP_SECURE_FAILURE:
        case ERROR_WINHTTP_SECURE_CERT_DATE_INVALID:
        case ERROR_WINHTTP_SECURE_CERT_CN_INVALID:
        case ERROR_WINHTTP_SECURE_INVALID_CA:
        case ERROR_WINHTTP_SECURE_CERT_REV_FAILED:
        case ERROR_WINHTTP_SECURE_CHANNEL_ERROR:
        case ERROR_WINHTTP_SECURE_INVALID_CERT:
        case ERROR_WINHTTP_SECURE_CERT_REVOKED:
        case ERROR_WINHTTP_SECURE_CERT_WRONG_USAGE:
        case ERROR_WINHTTP_CLIENT_AUTH_CERT_NEEDED:
            return SD_HTTP_TLS_ERROR;
        default:
            return SD_HTTP_NETWORK;
    }
}

static bool sd_validate_and_format_headers(
    const uint8_t *headers,
    size_t headers_len,
    wchar_t **out_wheaders,
    DWORD *out_wlen
) {
    *out_wheaders = NULL;
    *out_wlen = 0u;
    if (headers_len == 0u) {
        return true;
    }
    if (headers == NULL || headers_len > 65536u) {
        return false;
    }
    /* Reject any CR, NUL, or forbidden control byte across the whole header block. */
    for (size_t idx = 0u; idx < headers_len; ++idx) {
        uint8_t byte_val = headers[idx];
        if (byte_val == 0u || byte_val == (uint8_t)'\r' || byte_val == 0x7Fu) {
            return false;
        }
        if (byte_val < 0x20u && byte_val != (uint8_t)'\n' && byte_val != (uint8_t)'\t') {
            return false;
        }
    }

    /* Allow a single optional trailing '\n' at the very end. */
    size_t eff_len = headers_len;
    if (eff_len > 0u && headers[eff_len - 1u] == (uint8_t)'\n') {
        eff_len -= 1u;
        if (eff_len == 0u) {
            return false;
        }
    }

    /* Build CRLF-delimited UTF-8 block after validating every single line. */
    size_t line_count = 1u;
    for (size_t idx = 0u; idx < eff_len; ++idx) {
        if (headers[idx] == (uint8_t)'\n') {
            line_count += 1u;
        }
    }
    size_t cap = eff_len + line_count * 2u + 1u;
    uint8_t *crlf_buf = (uint8_t *)malloc(cap);
    if (crlf_buf == NULL) {
        return false;
    }
    size_t out_pos = 0u;
    size_t line_start = 0u;
    while (line_start <= eff_len) {
        size_t line_end = line_start;
        while (line_end < eff_len && headers[line_end] != (uint8_t)'\n') {
            line_end += 1u;
        }
        size_t line_len = line_end - line_start;
        if (line_len == 0u) {
            free(crlf_buf);
            return false;
        }
        /* Find ':' separator and validate RFC 7230 header field name. */
        size_t colon_pos = line_len;
        for (size_t pos = 0u; pos < line_len; ++pos) {
            if (headers[line_start + pos] == (uint8_t)':') {
                colon_pos = pos;
                break;
            }
        }
        if (colon_pos == 0u || colon_pos >= line_len) {
            free(crlf_buf);
            return false;
        }
        for (size_t pos = 0u; pos < colon_pos; ++pos) {
            if (!sd_is_ascii_tchar(headers[line_start + pos])) {
                free(crlf_buf);
                return false;
            }
        }
        memcpy(crlf_buf + out_pos, headers + line_start, line_len);
        out_pos += line_len;
        crlf_buf[out_pos++] = (uint8_t)'\r';
        crlf_buf[out_pos++] = (uint8_t)'\n';

        if (line_end >= eff_len) {
            break;
        }
        line_start = line_end + 1u;
    }

    int wlen = 0;
    bool conv_ok = sd_utf8_to_utf16_z(crlf_buf, out_pos, out_wheaders, &wlen);
    free(crlf_buf);
    if (!conv_ok) {
        return false;
    }
    *out_wlen = (DWORD)wlen;
    return true;
}

static bool sd_http_apply_remaining_timeout(HINTERNET h_req, ULONGLONG deadline) {
    ULONGLONG now = GetTickCount64();
    if (now >= deadline) {
        return false;
    }
    ULONGLONG rem_u64 = deadline - now;
    int rem_ms = (rem_u64 > (ULONGLONG)INT_MAX) ? INT_MAX : (int)rem_u64;
    if (rem_ms < 1) {
        rem_ms = 1;
    }
    (void)WinHttpSetTimeouts(h_req, rem_ms, rem_ms, rem_ms, rem_ms);
    return true;
}

int32_t sd_win32_http_request(
    const uint8_t *method, size_t method_len,
    const uint8_t *url, size_t url_len,
    const uint8_t *headers, size_t headers_len,
    const uint8_t *body, size_t body_len,
    uint32_t timeout_ms,
    uint32_t max_bytes,
    uint32_t allow_http,
    uint32_t *out_status,
    uint64_t *out_tok
) {
    if (out_status != NULL) {
        *out_status = 0u;
    }
    if (out_tok != NULL) {
        *out_tok = 0u;
    }

    uint32_t eff_timeout = (timeout_ms == 0u) ? 20000u : timeout_ms;
    uint32_t eff_max = (max_bytes == 0u) ? (12u * 1024u * 1024u) : max_bytes;

    /* Validate HTTP method (ASCII letters only, 1..16 bytes). */
    if (method == NULL || method_len == 0u || method_len > 16u) {
        return SD_HTTP_INVALID_URL;
    }
    wchar_t wmethod[18];
    for (size_t idx = 0u; idx < method_len; ++idx) {
        uint8_t ch = method[idx];
        bool is_alpha = (ch >= (uint8_t)'A' && ch <= (uint8_t)'Z') ||
                        (ch >= (uint8_t)'a' && ch <= (uint8_t)'z');
        if (!is_alpha) {
            return SD_HTTP_INVALID_URL;
        }
        wmethod[idx] = (wchar_t)ch;
    }
    wmethod[method_len] = L'\0';

    /* Validate URL length, no control/space bytes, and allowed scheme. */
    if (url == NULL || url_len < 8u || url_len > 8192u) {
        return SD_HTTP_INVALID_URL;
    }
    for (size_t idx = 0u; idx < url_len; ++idx) {
        if (url[idx] <= 0x20u || url[idx] == 0x7Fu) {
            return SD_HTTP_INVALID_URL;
        }
    }
    bool is_https = false;
    if (!sd_has_http_scheme_prefix(url, url_len, &is_https)) {
        return SD_HTTP_INVALID_URL;
    }
    if (!is_https && allow_http == 0u) {
        return SD_HTTP_INVALID_URL;
    }

    wchar_t *wurl = NULL;
    int wurl_len = 0;
    if (!sd_utf8_to_utf16_z(url, url_len, &wurl, &wurl_len)) {
        return SD_HTTP_INVALID_URL;
    }

    URL_COMPONENTSW uc;
    memset(&uc, 0, sizeof(uc));
    uc.dwStructSize = sizeof(uc);
    uc.dwSchemeLength = (DWORD)-1;
    uc.dwHostNameLength = (DWORD)-1;
    uc.dwUrlPathLength = (DWORD)-1;
    uc.dwExtraInfoLength = (DWORD)-1;

    if (!WinHttpCrackUrl(wurl, (DWORD)wurl_len, 0u, &uc)) {
        free(wurl);
        return SD_HTTP_INVALID_URL;
    }
    if (uc.dwHostNameLength == 0u || uc.lpszHostName == NULL) {
        free(wurl);
        return SD_HTTP_INVALID_URL;
    }
    if (uc.nScheme != INTERNET_SCHEME_HTTPS &&
        !(allow_http != 0u && uc.nScheme == INTERNET_SCHEME_HTTP)) {
        free(wurl);
        return SD_HTTP_INVALID_URL;
    }

    /* Validate headers strictly BEFORE touching network handles. */
    wchar_t *wheaders = NULL;
    DWORD wheaders_len = 0u;
    if (!sd_validate_and_format_headers(headers, headers_len, &wheaders, &wheaders_len)) {
        free(wurl);
        return SD_HTTP_INVALID_HEADER;
    }

    if (body_len > 0u && (body == NULL || body_len > (size_t)UINT32_MAX)) {
        free(wheaders);
        free(wurl);
        return SD_HTTP_NETWORK;
    }

    /* Copy host and target (path + query) into NUL-terminated strings. */
    wchar_t *whost = (wchar_t *)calloc((size_t)uc.dwHostNameLength + 1u, sizeof(wchar_t));
    size_t target_len = (size_t)uc.dwUrlPathLength + (size_t)uc.dwExtraInfoLength;
    wchar_t *wtarget = (wchar_t *)calloc(target_len + 2u, sizeof(wchar_t));
    if (whost == NULL || wtarget == NULL) {
        free(whost);
        free(wtarget);
        free(wheaders);
        free(wurl);
        return SD_HTTP_NETWORK;
    }
    memcpy(whost, uc.lpszHostName, (size_t)uc.dwHostNameLength * sizeof(wchar_t));
    whost[uc.dwHostNameLength] = L'\0';
    if (uc.dwUrlPathLength > 0u && uc.lpszUrlPath != NULL) {
        memcpy(wtarget, uc.lpszUrlPath, (size_t)uc.dwUrlPathLength * sizeof(wchar_t));
    }
    if (uc.dwExtraInfoLength > 0u && uc.lpszExtraInfo != NULL) {
        memcpy(
            wtarget + uc.dwUrlPathLength,
            uc.lpszExtraInfo,
            (size_t)uc.dwExtraInfoLength * sizeof(wchar_t)
        );
    }
    if (target_len == 0u) {
        wtarget[0] = L'/';
        wtarget[1] = L'\0';
    } else {
        wtarget[target_len] = L'\0';
    }
    INTERNET_PORT port = uc.nPort;
    DWORD req_flags = (uc.nScheme == INTERNET_SCHEME_HTTPS) ? WINHTTP_FLAG_SECURE : 0u;
    free(wurl);
    wurl = NULL;

    if (!InitOnceExecuteOnce(&g_http_once, sd_http_init_session, NULL, NULL) ||
        g_http_session == NULL) {
        free(whost);
        free(wtarget);
        free(wheaders);
        return SD_HTTP_NETWORK;
    }

    int32_t rc = SD_HTTP_NETWORK;
    HINTERNET h_conn = NULL;
    HINTERNET h_req = NULL;
    int req_slot = -1;
    uint64_t req_gen = 0u;
    uint8_t *resp_buf = NULL;
    size_t resp_len = 0u;
    size_t resp_cap = 0u;

    ULONGLONG deadline = GetTickCount64() + (ULONGLONG)eff_timeout;

    if (InterlockedCompareExchange(&g_http_aborted, 0L, 0L) != 0L) {
        rc = SD_HTTP_NETWORK;
        goto cleanup;
    }

    h_conn = WinHttpConnect(g_http_session, whost, port, 0u);
    if (h_conn == NULL) {
        rc = sd_map_winhttp_error(GetLastError());
        goto cleanup;
    }

    h_req = WinHttpOpenRequest(
        h_conn,
        wmethod,
        wtarget,
        NULL,
        WINHTTP_NO_REFERER,
        WINHTTP_DEFAULT_ACCEPT_TYPES,
        req_flags
    );
    if (h_req == NULL) {
        rc = sd_map_winhttp_error(GetLastError());
        goto cleanup;
    }
    req_slot = sd_http_req_track(h_req, &req_gen);
    if (req_slot == -2) {
        rc = SD_HTTP_NETWORK;
        goto cleanup;
    }

    int to_ms = (eff_timeout > (uint32_t)INT_MAX) ? INT_MAX : (int)eff_timeout;
    (void)WinHttpSetTimeouts(h_req, to_ms, to_ms, to_ms, to_ms);

    DWORD disable_redir = WINHTTP_DISABLE_REDIRECTS;
    (void)WinHttpSetOption(
        h_req,
        WINHTTP_OPTION_DISABLE_FEATURE,
        &disable_redir,
        sizeof(disable_redir)
    );

    DWORD req_decomp = WINHTTP_DECOMPRESSION_FLAG_ALL;
    (void)WinHttpSetOption(h_req, WINHTTP_OPTION_DECOMPRESSION, &req_decomp, sizeof(req_decomp));

    if (wheaders != NULL && wheaders_len > 0u) {
        if (!WinHttpAddRequestHeaders(
                h_req,
                wheaders,
                wheaders_len,
                WINHTTP_ADDREQ_FLAG_ADD
            )) {
            rc = SD_HTTP_INVALID_HEADER;
            goto cleanup;
        }
    }

    LPVOID body_ptr = (body_len > 0u) ? (LPVOID)body : WINHTTP_NO_REQUEST_DATA;
    if (!WinHttpSendRequest(
            h_req,
            WINHTTP_NO_ADDITIONAL_HEADERS,
            0u,
            body_ptr,
            (DWORD)body_len,
            (DWORD)body_len,
            0u
        )) {
        rc = sd_map_winhttp_error(GetLastError());
        goto cleanup;
    }

    if (!sd_http_apply_remaining_timeout(h_req, deadline)) {
        rc = SD_HTTP_TIMEOUT;
        goto cleanup;
    }

    if (!WinHttpReceiveResponse(h_req, NULL)) {
        rc = sd_map_winhttp_error(GetLastError());
        goto cleanup;
    }

    DWORD status_code = 0u;
    DWORD status_size = sizeof(status_code);
    if (!WinHttpQueryHeaders(
            h_req,
            WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
            WINHTTP_HEADER_NAME_BY_INDEX,
            &status_code,
            &status_size,
            WINHTTP_NO_HEADER_INDEX
        )) {
        rc = SD_HTTP_NETWORK;
        goto cleanup;
    }

    /* Enforce max_bytes against Content-Length if present. */
    wchar_t cl_buf[64];
    DWORD cl_size = sizeof(cl_buf);
    if (WinHttpQueryHeaders(
            h_req,
            WINHTTP_QUERY_CONTENT_LENGTH,
            WINHTTP_HEADER_NAME_BY_INDEX,
            cl_buf,
            &cl_size,
            WINHTTP_NO_HEADER_INDEX
        )) {
        wchar_t *endp = NULL;
        unsigned long long cl_val = wcstoull(cl_buf, &endp, 10);
        if (endp != cl_buf && cl_val > (unsigned long long)eff_max) {
            rc = SD_HTTP_BODY_TOO_LARGE;
            goto cleanup;
        }
    }

    /* Read response body while enforcing both wall-clock deadline and max_bytes. */
    for (;;) {
        if (!sd_http_apply_remaining_timeout(h_req, deadline)) {
            rc = SD_HTTP_TIMEOUT;
            goto cleanup;
        }

        DWORD avail = 0u;
        if (!WinHttpQueryDataAvailable(h_req, &avail)) {
            rc = sd_map_winhttp_error(GetLastError());
            goto cleanup;
        }
        if (avail == 0u) {
            break;
        }

        size_t chunk = (size_t)avail;
        if (chunk > 65536u) {
            chunk = 65536u;
        }
        if (resp_len >= (size_t)eff_max) {
            /* Probe 1 byte to confirm whether more data exists beyond eff_max. */
            uint8_t extra = 0u;
            DWORD extra_got = 0u;
            if (!WinHttpReadData(h_req, &extra, 1u, &extra_got)) {
                rc = sd_map_winhttp_error(GetLastError());
                goto cleanup;
            }
            if (extra_got > 0u) {
                rc = SD_HTTP_BODY_TOO_LARGE;
                goto cleanup;
            }
            break;
        }
        size_t room_left = (size_t)eff_max - resp_len;
        if (chunk > room_left + 1u) {
            chunk = room_left + 1u;
        }

        if (resp_len + chunk > resp_cap) {
            size_t new_cap = (resp_cap == 0u) ? 4096u : resp_cap * 2u;
            while (new_cap < resp_len + chunk) {
                new_cap *= 2u;
            }
            if (new_cap > (size_t)eff_max + 1u) {
                new_cap = (size_t)eff_max + 1u;
            }
            uint8_t *grown = (uint8_t *)realloc(resp_buf, new_cap);
            if (grown == NULL) {
                rc = SD_HTTP_NETWORK;
                goto cleanup;
            }
            resp_buf = grown;
            resp_cap = new_cap;
        }

        DWORD got = 0u;
        if (!WinHttpReadData(h_req, resp_buf + resp_len, (DWORD)chunk, &got)) {
            rc = sd_map_winhttp_error(GetLastError());
            goto cleanup;
        }
        if (got == 0u) {
            break;
        }
        resp_len += (size_t)got;
        if (resp_len > (size_t)eff_max) {
            rc = SD_HTTP_BODY_TOO_LARGE;
            goto cleanup;
        }
    }

    uint64_t tok = sd_tok_store(resp_buf, resp_len, false);
    resp_buf = NULL; /* Ownership moved to token store (or freed by sd_tok_store). */
    if (tok == 0u) {
        rc = SD_HTTP_NETWORK;
        goto cleanup;
    }

    if (out_status != NULL) {
        *out_status = (uint32_t)status_code;
    }
    if (out_tok != NULL) {
        *out_tok = tok;
    }
    rc = SD_HTTP_OK;

cleanup:
    if (resp_buf != NULL) {
        free(resp_buf);
    }
    if (h_req != NULL) {
        sd_http_req_close_slot(req_slot, req_gen, h_req);
        h_req = NULL;
    }
    if (h_conn != NULL) {
        (void)WinHttpCloseHandle(h_conn);
    }
    free(whost);
    free(wtarget);
    free(wheaders);
    return rc;
}

/* ========================================================================= */
/* Windows DPAPI (byte-for-byte compatible with SportsDesk 2.3.0 secrets.rs) */
/* ========================================================================= */

int32_t sd_win32_dpapi_protect(
    const uint8_t *plain,
    size_t plain_len,
    uint64_t *out_tok
) {
    if (out_tok != NULL) {
        *out_tok = 0u;
    }
    if (plain == NULL || plain_len == 0u || plain_len > 16384u || out_tok == NULL) {
        return 1;
    }

    int wlen = MultiByteToWideChar(
        CP_UTF8,
        MB_ERR_INVALID_CHARS,
        (const char *)plain,
        (int)plain_len,
        NULL,
        0
    );
    if (wlen <= 0) {
        return 1;
    }

    size_t wbytes = (size_t)wlen * sizeof(wchar_t);
    wchar_t *wbuf = (wchar_t *)malloc(wbytes);
    if (wbuf == NULL) {
        return 3;
    }
    int written = MultiByteToWideChar(
        CP_UTF8,
        MB_ERR_INVALID_CHARS,
        (const char *)plain,
        (int)plain_len,
        wbuf,
        wlen
    );
    if (written != wlen) {
        SecureZeroMemory(wbuf, wbytes);
        free(wbuf);
        return 1;
    }

    /* Exact UTF-16LE byte count with NO trailing NUL! */
    DATA_BLOB in_blob;
    in_blob.cbData = (DWORD)wbytes;
    in_blob.pbData = (BYTE *)wbuf;

    DATA_BLOB out_blob;
    out_blob.cbData = 0u;
    out_blob.pbData = NULL;

    BOOL ok = CryptProtectData(
        &in_blob,
        NULL,
        NULL,
        NULL,
        NULL,
        CRYPTPROTECT_UI_FORBIDDEN,
        &out_blob
    );
    SecureZeroMemory(wbuf, wbytes);
    free(wbuf);

    if (!ok || out_blob.pbData == NULL || out_blob.cbData == 0u || out_blob.cbData > 32768u) {
        if (out_blob.pbData != NULL) {
            if (out_blob.cbData > 0u) {
                SecureZeroMemory(out_blob.pbData, out_blob.cbData);
            }
            (void)LocalFree(out_blob.pbData);
        }
        return 2;
    }

    size_t hex_len = (size_t)out_blob.cbData * 2u;
    uint8_t *hex_buf = (uint8_t *)malloc(hex_len);
    if (hex_buf == NULL) {
        SecureZeroMemory(out_blob.pbData, out_blob.cbData);
        (void)LocalFree(out_blob.pbData);
        return 3;
    }
    sd_hex_encode_lower(out_blob.pbData, (size_t)out_blob.cbData, hex_buf);
    SecureZeroMemory(out_blob.pbData, out_blob.cbData);
    (void)LocalFree(out_blob.pbData);

    uint64_t tok = sd_tok_store(hex_buf, hex_len, false);
    if (tok == 0u) {
        return 3;
    }
    *out_tok = tok;
    return 0;
}

static bool sd_is_ascii_space(uint8_t ch) {
    return ch == (uint8_t)' ' || ch == (uint8_t)'\t' ||
           ch == (uint8_t)'\r' || ch == (uint8_t)'\n' ||
           ch == (uint8_t)'\v' || ch == (uint8_t)'\f';
}

int32_t sd_win32_dpapi_unprotect(
    const uint8_t *hex_in,
    size_t hex_len,
    uint64_t *out_tok
) {
    if (out_tok != NULL) {
        *out_tok = 0u;
    }
    if (hex_in == NULL || hex_len == 0u || out_tok == NULL) {
        return 1;
    }

    /* Strip optional leading UTF-8 BOM (EF BB BF). */
    size_t start_off = 0u;
    if (hex_len >= 3u && hex_in[0] == 0xEFu && hex_in[1] == 0xBBu && hex_in[2] == 0xBFu) {
        start_off = 3u;
    }

    /* Pick the LAST non-empty trimmed line (PowerShell ConvertFrom-SecureString compat). */
    size_t best_start = 0u;
    size_t best_len = 0u;
    size_t cur = start_off;
    while (cur < hex_len) {
        size_t nl = cur;
        while (nl < hex_len && hex_in[nl] != (uint8_t)'\n') {
            nl += 1u;
        }
        size_t s = cur;
        size_t e = nl;
        while (s < e && sd_is_ascii_space(hex_in[s])) {
            s += 1u;
        }
        while (e > s && sd_is_ascii_space(hex_in[e - 1u])) {
            e -= 1u;
        }
        if (e > s) {
            best_start = s;
            best_len = e - s;
        }
        cur = (nl < hex_len) ? (nl + 1u) : hex_len;
    }

    if (best_len == 0u || best_len > 65536u || (best_len % 2u) != 0u) {
        return 1;
    }

    size_t cipher_len = best_len / 2u;
    uint8_t *cipher = (uint8_t *)malloc(cipher_len);
    if (cipher == NULL) {
        return 3;
    }
    for (size_t idx = 0u; idx < cipher_len; ++idx) {
        int hi = sd_hex_nibble(hex_in[best_start + idx * 2u]);
        int lo = sd_hex_nibble(hex_in[best_start + idx * 2u + 1u]);
        if (hi < 0 || lo < 0) {
            free(cipher);
            return 1;
        }
        cipher[idx] = (uint8_t)((hi << 4) | lo);
    }

    DATA_BLOB in_blob;
    in_blob.cbData = (DWORD)cipher_len;
    in_blob.pbData = cipher;

    DATA_BLOB out_blob;
    out_blob.cbData = 0u;
    out_blob.pbData = NULL;

    BOOL ok = CryptUnprotectData(
        &in_blob,
        NULL,
        NULL,
        NULL,
        NULL,
        CRYPTPROTECT_UI_FORBIDDEN,
        &out_blob
    );
    free(cipher);

    if (!ok || out_blob.pbData == NULL || out_blob.cbData == 0u || (out_blob.cbData % 2u) != 0u) {
        if (out_blob.pbData != NULL) {
            if (out_blob.cbData > 0u) {
                SecureZeroMemory(out_blob.pbData, out_blob.cbData);
            }
            (void)LocalFree(out_blob.pbData);
        }
        return 2;
    }

    uint8_t *utf8_buf = NULL;
    size_t utf8_len = 0u;
    bool conv_ok = sd_utf16_to_utf8_alloc(
        (const wchar_t *)out_blob.pbData,
        (int)(out_blob.cbData / 2u),
        &utf8_buf,
        &utf8_len
    );
    SecureZeroMemory(out_blob.pbData, out_blob.cbData);
    (void)LocalFree(out_blob.pbData);

    if (!conv_ok || utf8_buf == NULL) {
        return 2;
    }

    /* Trim trailing \r and \n to match SportsDesk 2.3.0 secrets.rs. */
    while (utf8_len > 0u &&
           (utf8_buf[utf8_len - 1u] == (uint8_t)'\r' ||
            utf8_buf[utf8_len - 1u] == (uint8_t)'\n')) {
        utf8_buf[utf8_len - 1u] = 0u;
        utf8_len -= 1u;
    }
    if (utf8_len == 0u) {
        free(utf8_buf);
        return 2;
    }

    uint64_t tok = sd_tok_store(utf8_buf, utf8_len, true);
    if (tok == 0u) {
        return 3;
    }
    *out_tok = tok;
    return 0;
}

/* ========================================================================= */
/* Windows CNG SHA-256 (bcrypt.dll, InitOnce-cached algorithm provider)      */
/* ========================================================================= */

static INIT_ONCE g_sha256_once = INIT_ONCE_STATIC_INIT;
static BCRYPT_ALG_HANDLE g_sha256_alg = NULL;
static DWORD g_sha256_obj_len = 0u;

static BOOL CALLBACK sd_sha256_init_alg(PINIT_ONCE once, PVOID param, PVOID *ctx) {
    (void)once;
    (void)param;
    (void)ctx;

    BCRYPT_ALG_HANDLE h_alg = NULL;
    NTSTATUS st = BCryptOpenAlgorithmProvider(&h_alg, BCRYPT_SHA256_ALGORITHM, NULL, 0u);
    if (st < 0 || h_alg == NULL) {
        return FALSE;
    }

    DWORD obj_len = 0u;
    DWORD res_len = 0u;
    st = BCryptGetProperty(
        h_alg,
        BCRYPT_OBJECT_LENGTH,
        (PUCHAR)&obj_len,
        sizeof(obj_len),
        &res_len,
        0u
    );
    if (st < 0 || obj_len == 0u) {
        (void)BCryptCloseAlgorithmProvider(h_alg, 0u);
        return FALSE;
    }

    g_sha256_alg = h_alg;
    g_sha256_obj_len = obj_len;
    return TRUE;
}

int32_t sd_win32_sha256(
    const uint8_t *data,
    size_t data_len,
    uint8_t *out_hex,
    size_t out_cap
) {
    if (out_hex == NULL || out_cap < 64u) {
        return 1;
    }
    if (data_len > 0u && data == NULL) {
        return 1;
    }

    if (!InitOnceExecuteOnce(&g_sha256_once, sd_sha256_init_alg, NULL, NULL) ||
        g_sha256_alg == NULL ||
        g_sha256_obj_len == 0u) {
        return 2;
    }

    BCRYPT_HASH_HANDLE h_hash = NULL;
    uint8_t stack_obj[1024];
    uint8_t *heap_obj = NULL;
    int32_t rc = 2;

    DWORD obj_len = g_sha256_obj_len;
    uint8_t *obj_buf = stack_obj;
    if (obj_len > sizeof(stack_obj)) {
        heap_obj = (uint8_t *)malloc(obj_len);
        if (heap_obj == NULL) {
            goto done;
        }
        obj_buf = heap_obj;
    }

    NTSTATUS st = BCryptCreateHash(g_sha256_alg, &h_hash, obj_buf, obj_len, NULL, 0u, 0u);
    if (st < 0) {
        goto done;
    }

    size_t offset = 0u;
    while (offset < data_len) {
        size_t rem = data_len - offset;
        ULONG chunk = (rem > (size_t)0x40000000u) ? 0x40000000u : (ULONG)rem;
        st = BCryptHashData(h_hash, (PUCHAR)(uintptr_t)(data + offset), chunk, 0u);
        if (st < 0) {
            goto done;
        }
        offset += (size_t)chunk;
    }

    uint8_t digest[32];
    st = BCryptFinishHash(h_hash, digest, sizeof(digest), 0u);
    if (st < 0) {
        goto done;
    }

    sd_hex_encode_lower(digest, sizeof(digest), out_hex);
    rc = 0;

done:
    if (h_hash != NULL) {
        (void)BCryptDestroyHash(h_hash);
    }
    if (heap_obj != NULL) {
        free(heap_obj);
    }
    return rc;
}

/* ========================================================================= */
/* Local App Data & Secrets Paths                                            */
/* ========================================================================= */

static bool sd_get_local_appdata_base(wchar_t **out_base, size_t *out_chars) {
    *out_base = NULL;
    *out_chars = 0u;

    DWORD needed = GetEnvironmentVariableW(L"LOCALAPPDATA", NULL, 0u);
    if (needed > 1u) {
        wchar_t *buf = (wchar_t *)calloc((size_t)needed + 1u, sizeof(wchar_t));
        if (buf == NULL) {
            return false;
        }
        DWORD got = GetEnvironmentVariableW(L"LOCALAPPDATA", buf, needed);
        if (got > 0u && got < needed) {
            *out_base = buf;
            *out_chars = (size_t)got;
            return true;
        }
        free(buf);
    }

    /* Fallback to %USERPROFILE%\AppData\Local (matching SportsDesk 2.3.0). */
    DWORD up_needed = GetEnvironmentVariableW(L"USERPROFILE", NULL, 0u);
    if (up_needed > 1u) {
        static const wchar_t k_suffix[] = L"\\AppData\\Local";
        size_t suf_len = (sizeof(k_suffix) / sizeof(wchar_t)) - 1u;
        wchar_t *buf = (wchar_t *)calloc((size_t)up_needed + suf_len + 2u, sizeof(wchar_t));
        if (buf == NULL) {
            return false;
        }
        DWORD got = GetEnvironmentVariableW(L"USERPROFILE", buf, up_needed);
        if (got > 0u && got < up_needed) {
            memcpy(buf + got, k_suffix, (suf_len + 1u) * sizeof(wchar_t));
            *out_base = buf;
            *out_chars = (size_t)got + suf_len;
            return true;
        }
        free(buf);
    }
    return false;
}

static void sd_ensure_dir_w(const wchar_t *dir_path) {
    if (!CreateDirectoryW(dir_path, NULL)) {
        (void)GetLastError();
    }
}

int32_t sd_win32_app_data_dir(uint64_t *out_tok) {
    if (out_tok == NULL) {
        return 1;
    }
    *out_tok = 0u;

    wchar_t *base = NULL;
    size_t base_len = 0u;
    if (!sd_get_local_appdata_base(&base, &base_len)) {
        return 1;
    }

    static const wchar_t k_tail[] = L"\\com.world.sportsdesk";
    size_t tail_len = (sizeof(k_tail) / sizeof(wchar_t)) - 1u;
    wchar_t *full = (wchar_t *)calloc(base_len + tail_len + 1u, sizeof(wchar_t));
    if (full == NULL) {
        free(base);
        return 2;
    }
    memcpy(full, base, base_len * sizeof(wchar_t));
    memcpy(full + base_len, k_tail, (tail_len + 1u) * sizeof(wchar_t));
    free(base);

    sd_ensure_dir_w(full);

    uint8_t *utf8 = NULL;
    size_t utf8_len = 0u;
    bool ok = sd_utf16_to_utf8_alloc(full, (int)(base_len + tail_len), &utf8, &utf8_len);
    free(full);
    if (!ok) {
        return 2;
    }
    uint64_t tok = sd_tok_store(utf8, utf8_len, false);
    if (tok == 0u) {
        return 2;
    }
    *out_tok = tok;
    return 0;
}

int32_t sd_win32_secrets_dir(uint64_t *out_tok) {
    if (out_tok == NULL) {
        return 1;
    }
    *out_tok = 0u;

    wchar_t *base = NULL;
    size_t base_len = 0u;
    if (!sd_get_local_appdata_base(&base, &base_len)) {
        return 1;
    }

    static const wchar_t k_parent[] = L"\\SportsDesk";
    static const wchar_t k_child[] = L"\\secrets";
    size_t p_len = (sizeof(k_parent) / sizeof(wchar_t)) - 1u;
    size_t c_len = (sizeof(k_child) / sizeof(wchar_t)) - 1u;

    wchar_t *full = (wchar_t *)calloc(base_len + p_len + c_len + 1u, sizeof(wchar_t));
    if (full == NULL) {
        free(base);
        return 2;
    }
    memcpy(full, base, base_len * sizeof(wchar_t));
    memcpy(full + base_len, k_parent, (p_len + 1u) * sizeof(wchar_t));
    free(base);
    sd_ensure_dir_w(full);

    memcpy(full + base_len + p_len, k_child, (c_len + 1u) * sizeof(wchar_t));
    sd_ensure_dir_w(full);

    uint8_t *utf8 = NULL;
    size_t utf8_len = 0u;
    bool ok = sd_utf16_to_utf8_alloc(full, (int)(base_len + p_len + c_len), &utf8, &utf8_len);
    free(full);
    if (!ok) {
        return 2;
    }
    uint64_t tok = sd_tok_store(utf8, utf8_len, false);
    if (tok == 0u) {
        return 2;
    }
    *out_tok = tok;
    return 0;
}

/* ========================================================================= */
/* Desktop Helpers: URL Open, File Dialog, Folder Picker                     */
/* ========================================================================= */

int32_t sd_win32_open_url(const uint8_t *url, size_t len) {
    if (url == NULL || len < 8u || len > 4096u) {
        return 1;
    }
    for (size_t idx = 0u; idx < len; ++idx) {
        if (url[idx] <= 0x20u || url[idx] == 0x7Fu) {
            return 1;
        }
    }
    if (!sd_has_http_scheme_prefix(url, len, NULL)) {
        return 1;
    }
    wchar_t *wurl = NULL;
    if (!sd_utf8_to_utf16_z(url, len, &wurl, NULL)) {
        return 1;
    }
    HINSTANCE res = ShellExecuteW(NULL, L"open", wurl, NULL, NULL, SW_SHOWNORMAL);
    free(wurl);
    return ((INT_PTR)res > 32) ? 0 : 2;
}

int32_t sd_win32_file_dialog(
    uint32_t is_save,
    const uint8_t *title, size_t title_len,
    const uint8_t *default_name, size_t default_len,
    const uint8_t *ext, size_t ext_len,
    uint64_t *out_tok
) {
    if (out_tok == NULL) {
        return 2;
    }
    *out_tok = 0u;

    wchar_t *wtitle = NULL;
    wchar_t *wdef = NULL;
    wchar_t *wext = NULL;
    if (title_len > 0u && !sd_utf8_to_utf16_z(title, title_len, &wtitle, NULL)) {
        return 2;
    }
    if (default_len > 0u && !sd_utf8_to_utf16_z(default_name, default_len, &wdef, NULL)) {
        free(wtitle);
        return 2;
    }
    if (ext_len > 0u && !sd_utf8_to_utf16_z(ext, ext_len, &wext, NULL)) {
        free(wdef);
        free(wtitle);
        return 2;
    }

    const wchar_t *clean_ext = wext;
    if (clean_ext != NULL && clean_ext[0] == L'.') {
        clean_ext += 1;
    }
    if (clean_ext != NULL && wcslen(clean_ext) > 32u) {
        free(wext);
        free(wdef);
        free(wtitle);
        return 2;
    }

    wchar_t filter_buf[512];
    memset(filter_buf, 0, sizeof(filter_buf));
    if (clean_ext != NULL && clean_ext[0] != L'\0') {
        size_t pos = 0u;
        int n1 = _snwprintf_s(filter_buf + pos, 512u - pos, _TRUNCATE, L"*.%ls", clean_ext);
        if (n1 > 0) {
            pos += (size_t)n1 + 1u;
            int n2 = _snwprintf_s(filter_buf + pos, 512u - pos, _TRUNCATE, L"*.%ls", clean_ext);
            if (n2 > 0) {
                pos += (size_t)n2 + 1u;
            }
        }
        static const wchar_t k_all_lbl[] = L"All files (*.*)";
        static const wchar_t k_all_pat[] = L"*.*";
        if (pos + 24u < 512u) {
            memcpy(filter_buf + pos, k_all_lbl, sizeof(k_all_lbl));
            pos += (sizeof(k_all_lbl) / sizeof(wchar_t));
            memcpy(filter_buf + pos, k_all_pat, sizeof(k_all_pat));
        }
    } else {
        static const wchar_t k_default_filter[] = L"All files (*.*)\0*.*\0";
        memcpy(filter_buf, k_default_filter, sizeof(k_default_filter));
    }

    wchar_t file_buf[4096];
    memset(file_buf, 0, sizeof(file_buf));
    if (wdef != NULL) {
        size_t dlen = wcslen(wdef);
        if (dlen < 4095u) {
            memcpy(file_buf, wdef, (dlen + 1u) * sizeof(wchar_t));
        }
    }

    OPENFILENAMEW ofn;
    memset(&ofn, 0, sizeof(ofn));
    ofn.lStructSize = sizeof(ofn);
    ofn.lpstrFilter = filter_buf;
    ofn.nFilterIndex = 1u;
    ofn.lpstrFile = file_buf;
    ofn.nMaxFile = 4096u;
    ofn.lpstrTitle = (wtitle != NULL && wtitle[0] != L'\0') ? wtitle : NULL;
    ofn.lpstrDefExt = (clean_ext != NULL && clean_ext[0] != L'\0') ? clean_ext : NULL;
    ofn.Flags = OFN_NOCHANGEDIR | OFN_PATHMUSTEXIST | OFN_EXPLORER |
                (is_save != 0u ? OFN_OVERWRITEPROMPT : OFN_FILEMUSTEXIST);

    BOOL picked = (is_save != 0u) ? GetSaveFileNameW(&ofn) : GetOpenFileNameW(&ofn);
    free(wext);
    free(wdef);
    free(wtitle);

    if (!picked) {
        return (CommDlgExtendedError() == 0u) ? 1 : 2;
    }

    uint8_t *utf8 = NULL;
    size_t utf8_len = 0u;
    if (!sd_utf16_to_utf8_alloc(file_buf, (int)wcslen(file_buf), &utf8, &utf8_len)) {
        return 2;
    }
    uint64_t tok = sd_tok_store(utf8, utf8_len, false);
    if (tok == 0u) {
        return 2;
    }
    *out_tok = tok;
    return 0;
}

int32_t sd_win32_pick_folder(
    const uint8_t *title,
    size_t title_len,
    uint64_t *out_tok
) {
    if (out_tok == NULL) {
        return 2;
    }
    *out_tok = 0u;

    wchar_t *wtitle = NULL;
    if (title_len > 0u && !sd_utf8_to_utf16_z(title, title_len, &wtitle, NULL)) {
        return 2;
    }

    HRESULT hr_co = CoInitializeEx(NULL, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
    bool need_uninit = SUCCEEDED(hr_co);
    if (FAILED(hr_co) && hr_co != RPC_E_CHANGED_MODE) {
        free(wtitle);
        return 2;
    }

    int32_t rc = 2;
    IFileOpenDialog *pfd = NULL;
    HRESULT hr = CoCreateInstance(
        &CLSID_FileOpenDialog,
        NULL,
        CLSCTX_INPROC_SERVER,
        &IID_IFileOpenDialog,
        (void **)&pfd
    );
    if (SUCCEEDED(hr) && pfd != NULL) {
        DWORD opts = 0u;
        if (SUCCEEDED(IFileOpenDialog_GetOptions(pfd, &opts))) {
            (void)IFileOpenDialog_SetOptions(
                pfd,
                opts | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_NOCHANGEDIR
            );
        }
        if (wtitle != NULL && wtitle[0] != L'\0') {
            (void)IFileOpenDialog_SetTitle(pfd, wtitle);
        }
        hr = IFileOpenDialog_Show(pfd, NULL);
        if (SUCCEEDED(hr)) {
            IShellItem *psi = NULL;
            if (SUCCEEDED(IFileOpenDialog_GetResult(pfd, &psi)) && psi != NULL) {
                PWSTR wpath = NULL;
                if (SUCCEEDED(IShellItem_GetDisplayName(psi, SIGDN_FILESYSPATH, &wpath)) &&
                    wpath != NULL) {
                    uint8_t *utf8 = NULL;
                    size_t utf8_len = 0u;
                    if (sd_utf16_to_utf8_alloc(wpath, (int)wcslen(wpath), &utf8, &utf8_len)) {
                        uint64_t tok = sd_tok_store(utf8, utf8_len, false);
                        if (tok != 0u) {
                            *out_tok = tok;
                            rc = 0;
                        }
                    }
                    CoTaskMemFree(wpath);
                }
                (void)IShellItem_Release(psi);
            }
        } else if (hr == HRESULT_FROM_WIN32(ERROR_CANCELLED)) {
            rc = 1;
        }
        (void)IFileOpenDialog_Release(pfd);
    }

    if (need_uninit) {
        CoUninitialize();
    }
    free(wtitle);
    return rc;
}

/* ========================================================================= */
/* System Tray & Balloon Notifications (dedicated lightweight Win32 thread)  */
/* ========================================================================= */

#define WM_SD_TRAY_CB (WM_APP + 10u)
#define WM_SD_TRAY_SET_VISIBLE (WM_APP + 11u)
#define WM_SD_TRAY_NOTIFY (WM_APP + 12u)
#define WM_SD_TRAY_SHUTDOWN (WM_APP + 13u)

#define SD_TRAY_CMD_SHOW 1001u
#define SD_TRAY_CMD_QUIT 1002u

typedef struct {
    wchar_t title[64];
    wchar_t body[256];
} SdTrayNotif;

static SRWLOCK g_tray_lock = SRWLOCK_INIT;
static CONDITION_VARIABLE g_tray_cv = CONDITION_VARIABLE_INIT;
static HANDLE g_tray_thread = NULL;
static HWND g_tray_hwnd = NULL;
static bool g_tray_ready = false;
static bool g_tray_shutting_down = false;
static volatile LONG g_tray_action = 0;

/* Accessed exclusively from the tray message-pump thread. */
static bool g_tray_icon_added = false;
static UINT g_tray_taskbar_msg = 0u;
static HICON g_tray_icon = NULL;

static void sd_tray_fill_nid(NOTIFYICONDATAW *nid, HWND hwnd) {
    memset(nid, 0, sizeof(*nid));
    nid->cbSize = sizeof(*nid);
    nid->hWnd = hwnd;
    nid->uID = 1u;
    nid->uFlags = NIF_ICON | NIF_TIP | NIF_MESSAGE;
    nid->uCallbackMessage = WM_SD_TRAY_CB;
    nid->hIcon = g_tray_icon;
    static const wchar_t k_tip[] = L"SportsDesk";
    memcpy(nid->szTip, k_tip, sizeof(k_tip));
}

static void sd_tray_ensure_icon(HWND hwnd) {
    if (g_tray_icon_added) {
        return;
    }
    NOTIFYICONDATAW nid;
    sd_tray_fill_nid(&nid, hwnd);
    if (Shell_NotifyIconW(NIM_ADD, &nid)) {
        g_tray_icon_added = true;
    }
}

static void sd_tray_remove_icon(HWND hwnd) {
    if (!g_tray_icon_added) {
        return;
    }
    NOTIFYICONDATAW nid;
    memset(&nid, 0, sizeof(nid));
    nid.cbSize = sizeof(nid);
    nid.hWnd = hwnd;
    nid.uID = 1u;
    (void)Shell_NotifyIconW(NIM_DELETE, &nid);
    g_tray_icon_added = false;
}

static LRESULT CALLBACK sd_tray_wnd_proc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    if (g_tray_taskbar_msg != 0u && msg == g_tray_taskbar_msg) {
        if (g_tray_icon_added) {
            g_tray_icon_added = false;
            sd_tray_ensure_icon(hwnd);
        }
        return 0;
    }

    switch (msg) {
        case WM_SD_TRAY_CB: {
            UINT ev = (UINT)(lp & 0xFFFFu);
            if (ev == WM_LBUTTONUP || ev == WM_LBUTTONDBLCLK) {
                (void)InterlockedExchange(&g_tray_action, 1);
            } else if (ev == WM_RBUTTONUP || ev == WM_CONTEXTMENU) {
                HMENU hmenu = CreatePopupMenu();
                if (hmenu != NULL) {
                    (void)AppendMenuW(
                        hmenu,
                        MF_STRING,
                        SD_TRAY_CMD_SHOW,
                        L"\u041E\u0442\u043A\u0440\u044B\u0442\u044C SportsDesk"
                    );
                    (void)AppendMenuW(hmenu, MF_SEPARATOR, 0u, NULL);
                    (void)AppendMenuW(
                        hmenu,
                        MF_STRING,
                        SD_TRAY_CMD_QUIT,
                        L"\u0412\u044B\u0445\u043E\u0434"
                    );
                    (void)SetForegroundWindow(hwnd);
                    POINT pt;
                    (void)GetCursorPos(&pt);
                    UINT cmd = (UINT)TrackPopupMenu(
                        hmenu,
                        TPM_RIGHTBUTTON | TPM_RETURNCMD | TPM_NONOTIFY,
                        pt.x,
                        pt.y,
                        0,
                        hwnd,
                        NULL
                    );
                    (void)PostMessageW(hwnd, WM_NULL, 0u, 0);
                    (void)DestroyMenu(hmenu);
                    if (cmd == SD_TRAY_CMD_SHOW) {
                        (void)InterlockedExchange(&g_tray_action, 1);
                    } else if (cmd == SD_TRAY_CMD_QUIT) {
                        (void)InterlockedExchange(&g_tray_action, 2);
                    }
                }
            }
            return 0;
        }
        case WM_SD_TRAY_SET_VISIBLE:
            if (wp != 0u) {
                sd_tray_ensure_icon(hwnd);
            } else {
                sd_tray_remove_icon(hwnd);
            }
            return 0;
        case WM_SD_TRAY_NOTIFY: {
            SdTrayNotif *notif = (SdTrayNotif *)(uintptr_t)lp;
            if (notif != NULL) {
                sd_tray_ensure_icon(hwnd);
                NOTIFYICONDATAW nid;
                sd_tray_fill_nid(&nid, hwnd);
                nid.uFlags |= NIF_INFO;
                nid.dwInfoFlags = NIIF_INFO;
                memcpy(nid.szInfoTitle, notif->title, sizeof(notif->title));
                memcpy(nid.szInfo, notif->body, sizeof(notif->body));
                (void)Shell_NotifyIconW(NIM_MODIFY, &nid);
                free(notif);
            }
            return 0;
        }
        case WM_SD_TRAY_SHUTDOWN:
            sd_tray_remove_icon(hwnd);
            (void)DestroyWindow(hwnd);
            return 0;
        case WM_DESTROY: {
            MSG pending;
            while (PeekMessageW(&pending, hwnd, WM_SD_TRAY_NOTIFY, WM_SD_TRAY_NOTIFY, PM_REMOVE)) {
                free((void *)(uintptr_t)pending.lParam);
            }
            sd_tray_remove_icon(hwnd);
            PostQuitMessage(0);
            return 0;
        }
        default:
            return DefWindowProcW(hwnd, msg, wp, lp);
    }
}

static DWORD WINAPI sd_tray_thread_proc(LPVOID param) {
    (void)param;
    AcquireSRWLockExclusive(&g_tray_lock);
    if (g_tray_shutting_down) {
        g_tray_hwnd = NULL;
        g_tray_ready = true;
        WakeAllConditionVariable(&g_tray_cv);
        ReleaseSRWLockExclusive(&g_tray_lock);
        return 0u;
    }
    ReleaseSRWLockExclusive(&g_tray_lock);

    HINSTANCE hinst = GetModuleHandleW(NULL);
    static const wchar_t k_cls[] = L"SportsDeskWin32TrayClass";

    WNDCLASSEXW wc;
    memset(&wc, 0, sizeof(wc));
    wc.cbSize = sizeof(wc);
    wc.lpfnWndProc = sd_tray_wnd_proc;
    wc.hInstance = hinst;
    wc.lpszClassName = k_cls;
    (void)RegisterClassExW(&wc);

    g_tray_taskbar_msg = RegisterWindowMessageW(L"TaskbarCreated");
    g_tray_icon = LoadIconW(hinst, MAKEINTRESOURCEW(1));
    if (g_tray_icon == NULL) {
        g_tray_icon = LoadIconW(NULL, IDI_APPLICATION);
    }
    g_tray_icon_added = false;

    HWND hwnd = CreateWindowExW(
        0u,
        k_cls,
        L"SportsDeskTray",
        0u,
        0,
        0,
        0,
        0,
        NULL,
        NULL,
        hinst,
        NULL
    );

    AcquireSRWLockExclusive(&g_tray_lock);
    if (hwnd == NULL) {
        g_tray_hwnd = NULL;
        g_tray_ready = true;
        HANDLE failed_th = g_tray_thread;
        g_tray_thread = NULL;
        WakeAllConditionVariable(&g_tray_cv);
        ReleaseSRWLockExclusive(&g_tray_lock);
        if (failed_th != NULL) {
            (void)CloseHandle(failed_th);
        }
        return 1u;
    }
    if (g_tray_shutting_down) {
        g_tray_hwnd = NULL;
        g_tray_ready = true;
        WakeAllConditionVariable(&g_tray_cv);
        ReleaseSRWLockExclusive(&g_tray_lock);
        (void)DestroyWindow(hwnd);
        return 0u;
    }
    g_tray_hwnd = hwnd;
    g_tray_ready = true;
    WakeAllConditionVariable(&g_tray_cv);
    ReleaseSRWLockExclusive(&g_tray_lock);

    MSG msg;
    while (GetMessageW(&msg, NULL, 0u, 0u) > 0) {
        (void)TranslateMessage(&msg);
        (void)DispatchMessageW(&msg);
    }
    while (PeekMessageW(&msg, NULL, WM_SD_TRAY_NOTIFY, WM_SD_TRAY_NOTIFY, PM_REMOVE)) {
        free((void *)(uintptr_t)msg.lParam);
    }

    AcquireSRWLockExclusive(&g_tray_lock);
    g_tray_hwnd = NULL;
    g_tray_ready = false;
    HANDLE self_th = NULL;
    if (!g_tray_shutting_down) {
        self_th = g_tray_thread;
        g_tray_thread = NULL;
    }
    WakeAllConditionVariable(&g_tray_cv);
    ReleaseSRWLockExclusive(&g_tray_lock);
    if (self_th != NULL) {
        (void)CloseHandle(self_th);
    }
    return 0u;
}

static HWND sd_tray_ensure_thread(void) {
    AcquireSRWLockExclusive(&g_tray_lock);
    if (g_tray_shutting_down) {
        ReleaseSRWLockExclusive(&g_tray_lock);
        return NULL;
    }
    if (g_tray_hwnd != NULL) {
        HWND existing = g_tray_hwnd;
        ReleaseSRWLockExclusive(&g_tray_lock);
        return existing;
    }
    if (g_tray_thread == NULL) {
        g_tray_ready = false;
        g_tray_hwnd = NULL;
        g_tray_thread = CreateThread(NULL, 0u, sd_tray_thread_proc, NULL, 0u, NULL);
        if (g_tray_thread == NULL) {
            ReleaseSRWLockExclusive(&g_tray_lock);
            return NULL;
        }
    }

    ULONGLONG deadline = GetTickCount64() + 3000u;
    while (!g_tray_ready && !g_tray_shutting_down && g_tray_thread != NULL) {
        ULONGLONG now = GetTickCount64();
        if (now >= deadline) {
            break;
        }
        DWORD rem = (DWORD)(deadline - now);
        if (!SleepConditionVariableSRW(&g_tray_cv, &g_tray_lock, rem, 0u)) {
            if (GetLastError() == ERROR_TIMEOUT) {
                break;
            }
        }
    }

    HWND result = g_tray_shutting_down ? NULL : g_tray_hwnd;
    ReleaseSRWLockExclusive(&g_tray_lock);
    return result;
}

int32_t sd_win32_tray_init(uint32_t show_icon) {
    HWND hwnd = sd_tray_ensure_thread();
    if (hwnd == NULL) {
        return 1;
    }
    return PostMessageW(hwnd, WM_SD_TRAY_SET_VISIBLE, (WPARAM)(show_icon != 0u ? 1u : 0u), 0)
        ? 0
        : 1;
}

int32_t sd_win32_tray_notify(
    const uint8_t *title, size_t title_len,
    const uint8_t *body, size_t body_len
) {
    HWND hwnd = sd_tray_ensure_thread();
    if (hwnd == NULL) {
        return 1;
    }
    wchar_t *wtitle = NULL;
    wchar_t *wbody = NULL;
    if (title_len > 0u && !sd_utf8_to_utf16_z(title, title_len, &wtitle, NULL)) {
        return 1;
    }
    if (body_len > 0u && !sd_utf8_to_utf16_z(body, body_len, &wbody, NULL)) {
        free(wtitle);
        return 1;
    }

    SdTrayNotif *notif = (SdTrayNotif *)calloc(1u, sizeof(SdTrayNotif));
    if (notif == NULL) {
        free(wbody);
        free(wtitle);
        return 1;
    }
    if (wtitle != NULL) {
        (void)wcsncpy_s(notif->title, 64u, wtitle, _TRUNCATE);
    }
    if (wbody != NULL) {
        (void)wcsncpy_s(notif->body, 256u, wbody, _TRUNCATE);
    }
    free(wbody);
    free(wtitle);

    if (!PostMessageW(hwnd, WM_SD_TRAY_NOTIFY, 0u, (LPARAM)(uintptr_t)notif)) {
        free(notif);
        return 1;
    }
    return 0;
}

int32_t sd_win32_tray_poll_action(void) {
    return (int32_t)InterlockedExchange(&g_tray_action, 0);
}

void sd_win32_tray_shutdown(void) {
    HWND hwnd = NULL;
    HANDLE th = NULL;

    AcquireSRWLockExclusive(&g_tray_lock);
    while (g_tray_shutting_down) {
        if (!SleepConditionVariableSRW(&g_tray_cv, &g_tray_lock, 3000u, 0u)) {
            ReleaseSRWLockExclusive(&g_tray_lock);
            return;
        }
    }
    if (g_tray_thread == NULL && g_tray_hwnd == NULL) {
        ReleaseSRWLockExclusive(&g_tray_lock);
        (void)InterlockedExchange(&g_tray_action, 0);
        return;
    }
    g_tray_shutting_down = true;
    hwnd = g_tray_hwnd;
    th = g_tray_thread;
    g_tray_hwnd = NULL;
    g_tray_thread = NULL;
    g_tray_ready = false;
    WakeAllConditionVariable(&g_tray_cv);
    ReleaseSRWLockExclusive(&g_tray_lock);

    if (hwnd != NULL) {
        (void)PostMessageW(hwnd, WM_SD_TRAY_SHUTDOWN, 0u, 0);
    }
    if (th != NULL) {
        (void)WaitForSingleObject(th, 3000u);
        (void)CloseHandle(th);
    }

    AcquireSRWLockExclusive(&g_tray_lock);
    g_tray_hwnd = NULL;
    g_tray_ready = false;
    g_tray_shutting_down = false;
    WakeAllConditionVariable(&g_tray_cv);
    ReleaseSRWLockExclusive(&g_tray_lock);

    (void)InterlockedExchange(&g_tray_action, 0);
}

/* ========================================================================= */
/* Safe waveOut PCM Audio Playback (C-owned buffers, zero UAF)               */
/* ========================================================================= */

#define SD_AUDIO_MAX_SLOTS 8u

typedef struct {
    HWAVEOUT hwo;
    WAVEHDR *hdr;
    uint8_t *buf;
    bool active;
} SdAudioSlot;

static SRWLOCK g_audio_lock = SRWLOCK_INIT;
static SdAudioSlot g_audio_slots[SD_AUDIO_MAX_SLOTS];

static void sd_audio_close_slot(SdAudioSlot *slot, bool force_reset) {
    if (!slot->active) {
        return;
    }
    if (force_reset) {
        (void)waveOutReset(slot->hwo);
    }
    MMRESULT ur = MMSYSERR_NOERROR;
    if (slot->hdr != NULL) {
        ur = WAVERR_STILLPLAYING;
        for (int tries = 0; tries < 50; ++tries) {
            ur = waveOutUnprepareHeader(slot->hwo, slot->hdr, sizeof(WAVEHDR));
            if (ur != WAVERR_STILLPLAYING) {
                break;
            }
            Sleep(5u);
        }
    }
    MMRESULT cr = WAVERR_STILLPLAYING;
    for (int tries = 0; tries < 50; ++tries) {
        cr = waveOutClose(slot->hwo);
        if (cr != WAVERR_STILLPLAYING) {
            break;
        }
        Sleep(5u);
    }
    if (ur == MMSYSERR_NOERROR && cr != WAVERR_STILLPLAYING) {
        free(slot->hdr);
        free(slot->buf);
    }
    memset(slot, 0, sizeof(*slot));
}

static void sd_audio_reap_locked(bool force_all) {
    for (size_t idx = 0u; idx < SD_AUDIO_MAX_SLOTS; ++idx) {
        if (g_audio_slots[idx].active) {
            bool is_done =
                (g_audio_slots[idx].hdr == NULL) ||
                (((*(const volatile DWORD *)&g_audio_slots[idx].hdr->dwFlags) & WHDR_DONE) != 0u);
            if (force_all || is_done) {
                sd_audio_close_slot(&g_audio_slots[idx], force_all);
            }
        }
    }
}

int32_t sd_win32_play_pcm(
    const uint8_t *pcm,
    size_t pcm_len,
    uint32_t sample_rate,
    uint32_t channels
) {
    if (pcm == NULL || pcm_len == 0u || pcm_len > (16u * 1024u * 1024u)) {
        return 1;
    }
    if (sample_rate < 8000u || sample_rate > 192000u) {
        return 1;
    }
    if (channels != 1u && channels != 2u) {
        return 1;
    }
    if ((pcm_len % (size_t)(channels * 2u)) != 0u) {
        return 1;
    }

    uint8_t *pcm_copy = (uint8_t *)malloc(pcm_len);
    WAVEHDR *hdr = (WAVEHDR *)calloc(1u, sizeof(WAVEHDR));
    if (pcm_copy == NULL || hdr == NULL) {
        free(hdr);
        free(pcm_copy);
        return 2;
    }
    memcpy(pcm_copy, pcm, pcm_len);

    WAVEFORMATEX wfx;
    memset(&wfx, 0, sizeof(wfx));
    wfx.wFormatTag = WAVE_FORMAT_PCM;
    wfx.nChannels = (WORD)channels;
    wfx.nSamplesPerSec = sample_rate;
    wfx.wBitsPerSample = 16u;
    wfx.nBlockAlign = (WORD)(channels * 2u);
    wfx.nAvgBytesPerSec = sample_rate * (DWORD)wfx.nBlockAlign;

    AcquireSRWLockExclusive(&g_audio_lock);
    sd_audio_reap_locked(false);

    size_t chosen = SD_AUDIO_MAX_SLOTS;
    for (size_t idx = 0u; idx < SD_AUDIO_MAX_SLOTS; ++idx) {
        if (!g_audio_slots[idx].active) {
            chosen = idx;
            break;
        }
    }
    if (chosen == SD_AUDIO_MAX_SLOTS) {
        chosen = 0u;
        sd_audio_close_slot(&g_audio_slots[0], true);
    }

    HWAVEOUT hwo = NULL;
    MMRESULT mm = waveOutOpen(&hwo, WAVE_MAPPER, &wfx, 0u, 0u, CALLBACK_NULL);
    if (mm != MMSYSERR_NOERROR) {
        ReleaseSRWLockExclusive(&g_audio_lock);
        free(hdr);
        free(pcm_copy);
        return 2;
    }

    SdAudioSlot *slot = &g_audio_slots[chosen];
    memset(slot, 0, sizeof(*slot));
    slot->hwo = hwo;
    slot->hdr = hdr;
    slot->buf = pcm_copy;
    hdr->lpData = (LPSTR)pcm_copy;
    hdr->dwBufferLength = (DWORD)pcm_len;

    mm = waveOutPrepareHeader(hwo, hdr, sizeof(WAVEHDR));
    if (mm != MMSYSERR_NOERROR) {
        (void)waveOutClose(hwo);
        free(hdr);
        free(pcm_copy);
        memset(slot, 0, sizeof(*slot));
        ReleaseSRWLockExclusive(&g_audio_lock);
        return 2;
    }

    mm = waveOutWrite(hwo, hdr, sizeof(WAVEHDR));
    if (mm != MMSYSERR_NOERROR) {
        MMRESULT ur = waveOutUnprepareHeader(hwo, hdr, sizeof(WAVEHDR));
        MMRESULT cr = waveOutClose(hwo);
        if (ur == MMSYSERR_NOERROR && cr != WAVERR_STILLPLAYING) {
            free(hdr);
            free(pcm_copy);
        }
        memset(slot, 0, sizeof(*slot));
        ReleaseSRWLockExclusive(&g_audio_lock);
        return 2;
    }

    slot->active = true;
    ReleaseSRWLockExclusive(&g_audio_lock);
    return 0;
}

static LONG sd_volume_to_milli(double volume) {
    double clamped = volume;
    if (clamped != clamped || clamped < 0.0) {
        clamped = 0.0;
    } else if (clamped > 1.0) {
        clamped = 1.0;
    }
    LONG milli = (LONG)(clamped * 1000.0 + 0.5);
    if (milli < 0) {
        milli = 0;
    } else if (milli > 1000) {
        milli = 1000;
    }
    return milli;
}

static bool sd_waveout_teardown_ring(
    HWAVEOUT *p_hwo,
    WAVEHDR *hdrs,
    bool *slot_prepared,
    size_t slot_count
) {
    bool all_unprepared = true;
    if (p_hwo == NULL || *p_hwo == NULL) {
        return true;
    }
    HWAVEOUT hwo = *p_hwo;
    (void)waveOutReset(hwo);
    for (size_t i = 0u; i < slot_count; ++i) {
        if (slot_prepared[i]) {
            MMRESULT ur = WAVERR_STILLPLAYING;
            for (int tries = 0; tries < 50; ++tries) {
                ur = waveOutUnprepareHeader(hwo, &hdrs[i], sizeof(WAVEHDR));
                if (ur != WAVERR_STILLPLAYING) {
                    break;
                }
                Sleep(5u);
            }
            if (ur != MMSYSERR_NOERROR) {
                all_unprepared = false;
            }
            slot_prepared[i] = false;
        }
    }
    MMRESULT cr = WAVERR_STILLPLAYING;
    for (int tries = 0; tries < 50; ++tries) {
        cr = waveOutClose(hwo);
        if (cr != WAVERR_STILLPLAYING) {
            break;
        }
        Sleep(5u);
    }
    if (cr == WAVERR_STILLPLAYING) {
        all_unprepared = false;
    }
    *p_hwo = NULL;
    return all_unprepared;
}

#define SD_AMBIENT_SLOTS 4u

typedef struct {
    uint8_t *raw_pcm;
    size_t raw_len;
    uint32_t sample_rate;
    uint32_t channels;
    HWAVEOUT hwo;
    HANDLE wave_event;
    HANDLE stop_event;
    HANDLE thread;
    bool active;
} SdAmbientState;

typedef struct {
    const uint8_t *raw_pcm;
    size_t raw_len;
    uint32_t sample_rate;
    uint32_t channels;
    HWAVEOUT hwo;
    HANDLE wave_event;
    HANDLE stop_event;
} SdAmbientThreadCtx;

static SRWLOCK g_ambient_lock = SRWLOCK_INIT;
static SRWLOCK g_ambient_ctl_lock = SRWLOCK_INIT;
static SdAmbientState g_ambient;
static volatile LONG g_ambient_vol_milli = 1000;

static DWORD WINAPI sd_ambient_thread(LPVOID param) {
    SdAmbientThreadCtx *ctx = (SdAmbientThreadCtx *)param;
    if (ctx == NULL) {
        return 0u;
    }
    const uint8_t *raw_pcm = ctx->raw_pcm;
    size_t raw_len = ctx->raw_len;
    uint32_t sample_rate = ctx->sample_rate;
    uint32_t channels = ctx->channels;
    HWAVEOUT hwo = ctx->hwo;
    HANDLE wave_event = ctx->wave_event;
    HANDLE stop_event = ctx->stop_event;
    free(ctx);

    if (raw_pcm == NULL || raw_len == 0u || hwo == NULL ||
        wave_event == NULL || stop_event == NULL) {
        if (hwo != NULL) {
            (void)waveOutReset(hwo);
            for (int tries = 0; tries < 50; ++tries) {
                if (waveOutClose(hwo) != WAVERR_STILLPLAYING) {
                    break;
                }
                Sleep(5u);
            }
        }
        if (wave_event != NULL) {
            (void)CloseHandle(wave_event);
        }
        return 0u;
    }

    size_t chunk_frames = (size_t)(sample_rate / 25u); /* 40ms per chunk */
    if (chunk_frames < 64u) {
        chunk_frames = 64u;
    }
    size_t chunk_samples = chunk_frames * (size_t)channels;
    size_t chunk_bytes = chunk_samples * sizeof(int16_t);

    int16_t *ring_pcm = (int16_t *)calloc(
        SD_AMBIENT_SLOTS * chunk_samples,
        sizeof(int16_t)
    );
    WAVEHDR *hdrs = (WAVEHDR *)calloc(SD_AMBIENT_SLOTS, sizeof(WAVEHDR));
    if (ring_pcm == NULL || hdrs == NULL) {
        free(hdrs);
        free(ring_pcm);
        (void)waveOutReset(hwo);
        for (int tries = 0; tries < 50; ++tries) {
            if (waveOutClose(hwo) != WAVERR_STILLPLAYING) {
                break;
            }
            Sleep(5u);
        }
        (void)CloseHandle(wave_event);
        return 0u;
    }

    const int16_t *src_samples = (const int16_t *)raw_pcm;
    size_t total_samples = raw_len / sizeof(int16_t);
    size_t cursor = 0u;

    bool slot_prepared[SD_AMBIENT_SLOTS];
    memset(slot_prepared, 0, sizeof(slot_prepared));
    size_t next_slot = 0u;

    LONG prev_vol = InterlockedCompareExchange(&g_ambient_vol_milli, 0, 0);
    if (prev_vol < 0) {
        prev_vol = 0;
    } else if (prev_vol > 1000) {
        prev_vol = 1000;
    }

    for (;;) {
        if (WaitForSingleObject(stop_event, 0u) == WAIT_OBJECT_0) {
            break;
        }

        if (slot_prepared[next_slot]) {
            bool stopping = false;
            bool stalled = false;
            int stall_waits = 0;
            while (((*(const volatile DWORD *)&hdrs[next_slot].dwFlags) & WHDR_DONE) == 0u) {
                if (WaitForSingleObject(stop_event, 0u) == WAIT_OBJECT_0) {
                    stopping = true;
                    break;
                }
                HANDLE wave_waits[2] = { wave_event, stop_event };
                DWORD w = WaitForMultipleObjects(2u, wave_waits, FALSE, 100u);
                if (w == WAIT_OBJECT_0 + 1u) {
                    stopping = true;
                    break;
                }
                if (w == WAIT_TIMEOUT) {
                    stall_waits += 1;
                    if (stall_waits >= 30) {
                        stalled = true;
                        break;
                    }
                }
            }
            if (stopping || stalled) {
                break;
            }
            MMRESULT ur = WAVERR_STILLPLAYING;
            for (int tries = 0; tries < 10; ++tries) {
                ur = waveOutUnprepareHeader(hwo, &hdrs[next_slot], sizeof(WAVEHDR));
                if (ur != WAVERR_STILLPLAYING) {
                    break;
                }
                Sleep(1u);
            }
            if (ur != MMSYSERR_NOERROR) {
                break;
            }
            slot_prepared[next_slot] = false;
        }

        int16_t *slot_pcm = ring_pcm + (next_slot * chunk_samples);
        LONG vol_milli = InterlockedCompareExchange(&g_ambient_vol_milli, 0, 0);
        if (vol_milli < 0) {
            vol_milli = 0;
        } else if (vol_milli > 1000) {
            vol_milli = 1000;
        }

        if (prev_vol == vol_milli && vol_milli == 0) {
            memset(slot_pcm, 0, chunk_bytes);
            cursor = (cursor + chunk_samples) % total_samples;
        } else if (prev_vol == vol_milli && vol_milli == 1000) {
            size_t copied = 0u;
            while (copied < chunk_samples) {
                size_t take = total_samples - cursor;
                size_t rem = chunk_samples - copied;
                if (take > rem) {
                    take = rem;
                }
                memcpy(slot_pcm + copied, src_samples + cursor, take * sizeof(int16_t));
                copied += take;
                cursor += take;
                if (cursor >= total_samples) {
                    cursor = 0u;
                }
            }
        } else if (prev_vol == vol_milli) {
            for (size_t s = 0u; s < chunk_samples; ++s) {
                int32_t scaled = ((int32_t)src_samples[cursor] * (int32_t)vol_milli) / 1000;
                if (scaled > 32767) {
                    scaled = 32767;
                } else if (scaled < -32768) {
                    scaled = -32768;
                }
                slot_pcm[s] = (int16_t)scaled;
                cursor += 1u;
                if (cursor >= total_samples) {
                    cursor = 0u;
                }
            }
        } else {
            /* Click-free 40ms linear volume ramp across this chunk. */
            int32_t delta = (int32_t)vol_milli - (int32_t)prev_vol;
            size_t out_idx = 0u;
            for (size_t f = 0u; f < chunk_frames; ++f) {
                int32_t frame_vol = (int32_t)prev_vol +
                    (delta * (int32_t)(f + 1u)) / (int32_t)chunk_frames;
                for (uint32_t c = 0u; c < channels; ++c) {
                    int32_t scaled = ((int32_t)src_samples[cursor] * frame_vol) / 1000;
                    if (scaled > 32767) {
                        scaled = 32767;
                    } else if (scaled < -32768) {
                        scaled = -32768;
                    }
                    slot_pcm[out_idx++] = (int16_t)scaled;
                    cursor += 1u;
                    if (cursor >= total_samples) {
                        cursor = 0u;
                    }
                }
            }
            prev_vol = vol_milli;
        }

        memset(&hdrs[next_slot], 0, sizeof(WAVEHDR));
        hdrs[next_slot].lpData = (LPSTR)slot_pcm;
        hdrs[next_slot].dwBufferLength = (DWORD)chunk_bytes;

        if (waveOutPrepareHeader(hwo, &hdrs[next_slot], sizeof(WAVEHDR)) != MMSYSERR_NOERROR) {
            break;
        }
        slot_prepared[next_slot] = true;

        if (waveOutWrite(hwo, &hdrs[next_slot], sizeof(WAVEHDR)) != MMSYSERR_NOERROR) {
            break;
        }

        next_slot = (next_slot + 1u) % SD_AMBIENT_SLOTS;
    }

    bool all_unprepared = sd_waveout_teardown_ring(&hwo, hdrs, slot_prepared, SD_AMBIENT_SLOTS);
    if (all_unprepared) {
        (void)CloseHandle(wave_event);
        free(hdrs);
        free(ring_pcm);
    }
    return 0u;
}

static void sd_ambient_stop_unlocked_ctl(void) {
    HANDLE th = NULL;
    HANDLE stop_event = NULL;
    uint8_t *raw_pcm = NULL;

    AcquireSRWLockExclusive(&g_ambient_lock);
    if (!g_ambient.active) {
        ReleaseSRWLockExclusive(&g_ambient_lock);
        return;
    }
    th = g_ambient.thread;
    stop_event = g_ambient.stop_event;
    raw_pcm = g_ambient.raw_pcm;
    memset(&g_ambient, 0, sizeof(g_ambient));
    ReleaseSRWLockExclusive(&g_ambient_lock);

    if (stop_event != NULL) {
        (void)SetEvent(stop_event);
    }

    bool joined = true;
    if (th != NULL) {
        DWORD wait_rc = WaitForSingleObject(th, 3000u);
        joined = (wait_rc == WAIT_OBJECT_0);
        (void)CloseHandle(th);
    }
    if (joined) {
        if (stop_event != NULL) {
            (void)CloseHandle(stop_event);
        }
        free(raw_pcm);
    }
}

int32_t sd_win32_ambient_start(
    const uint8_t *pcm,
    size_t pcm_len,
    uint32_t sample_rate,
    uint32_t channels,
    double volume
) {
    if (pcm == NULL || pcm_len == 0u || pcm_len > (16u * 1024u * 1024u)) {
        return 1;
    }
    if (sample_rate < 8000u || sample_rate > 192000u) {
        return 1;
    }
    if (channels != 1u && channels != 2u) {
        return 1;
    }
    if ((pcm_len % (size_t)(channels * 2u)) != 0u) {
        return 1;
    }

    uint8_t *pcm_copy = (uint8_t *)malloc(pcm_len);
    SdAmbientThreadCtx *ctx = (SdAmbientThreadCtx *)calloc(1u, sizeof(SdAmbientThreadCtx));
    HANDLE stop_event = CreateEventW(NULL, TRUE, FALSE, NULL);
    HANDLE wave_event = CreateEventW(NULL, FALSE, FALSE, NULL);
    if (pcm_copy == NULL || ctx == NULL || stop_event == NULL || wave_event == NULL) {
        if (wave_event != NULL) {
            (void)CloseHandle(wave_event);
        }
        if (stop_event != NULL) {
            (void)CloseHandle(stop_event);
        }
        free(ctx);
        free(pcm_copy);
        return 2;
    }
    memcpy(pcm_copy, pcm, pcm_len);

    WAVEFORMATEX wfx;
    memset(&wfx, 0, sizeof(wfx));
    wfx.wFormatTag = WAVE_FORMAT_PCM;
    wfx.nChannels = (WORD)channels;
    wfx.nSamplesPerSec = sample_rate;
    wfx.wBitsPerSample = 16u;
    wfx.nBlockAlign = (WORD)(channels * 2u);
    wfx.nAvgBytesPerSec = sample_rate * (DWORD)wfx.nBlockAlign;

    (void)InterlockedExchange(&g_ambient_vol_milli, sd_volume_to_milli(volume));

    AcquireSRWLockExclusive(&g_ambient_ctl_lock);
    sd_ambient_stop_unlocked_ctl();

    HWAVEOUT hwo = NULL;
    MMRESULT mm = waveOutOpen(
        &hwo,
        WAVE_MAPPER,
        &wfx,
        (DWORD_PTR)wave_event,
        0u,
        CALLBACK_EVENT
    );
    if (mm != MMSYSERR_NOERROR || hwo == NULL) {
        ReleaseSRWLockExclusive(&g_ambient_ctl_lock);
        (void)CloseHandle(wave_event);
        (void)CloseHandle(stop_event);
        free(ctx);
        free(pcm_copy);
        return 2;
    }

    ctx->raw_pcm = pcm_copy;
    ctx->raw_len = pcm_len;
    ctx->sample_rate = sample_rate;
    ctx->channels = channels;
    ctx->hwo = hwo;
    ctx->wave_event = wave_event;
    ctx->stop_event = stop_event;

    HANDLE th = CreateThread(NULL, 0u, sd_ambient_thread, ctx, CREATE_SUSPENDED, NULL);
    if (th == NULL) {
        (void)waveOutClose(hwo);
        ReleaseSRWLockExclusive(&g_ambient_ctl_lock);
        (void)CloseHandle(wave_event);
        (void)CloseHandle(stop_event);
        free(ctx);
        free(pcm_copy);
        return 2;
    }

    AcquireSRWLockExclusive(&g_ambient_lock);
    g_ambient.raw_pcm = pcm_copy;
    g_ambient.raw_len = pcm_len;
    g_ambient.sample_rate = sample_rate;
    g_ambient.channels = channels;
    g_ambient.hwo = hwo;
    g_ambient.wave_event = wave_event;
    g_ambient.stop_event = stop_event;
    g_ambient.thread = th;
    g_ambient.active = true;
    ReleaseSRWLockExclusive(&g_ambient_lock);

    (void)ResumeThread(th);
    ReleaseSRWLockExclusive(&g_ambient_ctl_lock);
    return 0;
}

void sd_win32_ambient_set_volume(double volume) {
    (void)InterlockedExchange(&g_ambient_vol_milli, sd_volume_to_milli(volume));
}

void sd_win32_ambient_stop(void) {
    AcquireSRWLockExclusive(&g_ambient_ctl_lock);
    sd_ambient_stop_unlocked_ctl();
    ReleaseSRWLockExclusive(&g_ambient_ctl_lock);
}

void sd_win32_audio_shutdown(void) {
    sd_win32_ambient_stop();
    AcquireSRWLockExclusive(&g_audio_lock);
    sd_audio_reap_locked(true);
    ReleaseSRWLockExclusive(&g_audio_lock);
}

/* ========================================================================= */
/* Job-Object-Managed Single-Process ffmpeg.exe BGRA8 Video + waveOut Audio  */
/* ========================================================================= */

#define SD_VIDEO_STOPPED 0u
#define SD_VIDEO_BUFFERING 1u
#define SD_VIDEO_PLAYING 2u
#define SD_VIDEO_ERROR 3u

#define SD_VIDEO_AUDIO_SAMPLE_RATE 44100u
#define SD_VIDEO_AUDIO_CHANNELS 2u
#define SD_VIDEO_AUDIO_BITS 16u
#define SD_VIDEO_AUDIO_SLOTS 3u
#define SD_VIDEO_AUDIO_CHUNK_BYTES 7056u /* 40ms @ 44100 Hz, 2ch, s16le */
#define SD_VIDEO_AUDIO_PIPE_BYTES (SD_VIDEO_AUDIO_CHUNK_BYTES * 2u) /* 14112B (~80ms) */
#define SD_VIDEO_AUDIO_CHUNK_SAMPLES (SD_VIDEO_AUDIO_CHUNK_BYTES / sizeof(int16_t))

typedef struct {
    uint8_t *front_buf;
    uint8_t *back_buf;
    size_t frame_bytes;
    uint32_t width;
    uint32_t height;
    uint32_t state;
    uint64_t seq;
    HANDLE h_job;
    HANDLE h_proc;
    HANDLE h_pipe;
    HANDLE h_aud_pipe;
    HANDLE h_stop_event;
    HANDLE h_thread;
    HANDLE h_audio_thread;
    volatile LONG stop_req;
} SdVideoState;

typedef struct {
    wchar_t *ffmpeg_path;
    wchar_t *wurl;
    uint32_t width;
    uint32_t height;
    uint32_t preset;
    HANDLE stop_event;
} SdVideoReaderCtx;

typedef struct {
    HANDLE aud_pipe;
    HANDLE stop_event;
} SdVideoAudioCtx;

static SRWLOCK g_video_lock = SRWLOCK_INIT;
static SRWLOCK g_video_ctl_lock = SRWLOCK_INIT;
static SdVideoState g_video;
static uint64_t g_video_gen = 0u;
static volatile LONG g_video_vol_milli = 1000;
static volatile LONG g_video_muted = 0;

void sd_win32_video_set_volume(double volume, uint32_t muted) {
    (void)InterlockedExchange(&g_video_vol_milli, sd_volume_to_milli(volume));
    (void)InterlockedExchange(&g_video_muted, (muted != 0u) ? 1 : 0);
}

static bool sd_find_ffmpeg(wchar_t *out_path, DWORD out_cap) {
    if (out_path == NULL || out_cap == 0u) {
        return false;
    }

    /* 1. Check <exe_dir>\ffmpeg.exe first (bundled alongside executable). */
    wchar_t exe_buf[MAX_PATH * 4u];
    DWORD exe_cap = (DWORD)(sizeof(exe_buf) / sizeof(wchar_t));
    DWORD exe_len = GetModuleFileNameW(NULL, exe_buf, exe_cap);
    if (exe_len > 0u && exe_len < exe_cap) {
        DWORD dir_len = exe_len;
        while (dir_len > 0u &&
               exe_buf[dir_len - 1u] != L'\\' &&
               exe_buf[dir_len - 1u] != L'/') {
            dir_len -= 1u;
        }
        if (dir_len > 0u) {
            static const wchar_t k_ff_name[] = L"ffmpeg.exe";
            size_t name_len = (sizeof(k_ff_name) / sizeof(wchar_t)) - 1u;
            if ((size_t)dir_len + name_len + 1u <= (size_t)out_cap) {
                memcpy(out_path, exe_buf, (size_t)dir_len * sizeof(wchar_t));
                memcpy(out_path + dir_len, k_ff_name, (name_len + 1u) * sizeof(wchar_t));
                DWORD attrs = GetFileAttributesW(out_path);
                if (attrs != INVALID_FILE_ATTRIBUTES &&
                    (attrs & FILE_ATTRIBUTE_DIRECTORY) == 0u) {
                    return true;
                }
            }
        }
    }

    /* 2. Search %PATH% explicitly (never SearchPathW(NULL, ...) which searches CWD). */
    DWORD needed = GetEnvironmentVariableW(L"PATH", NULL, 0u);
    if (needed > 1u) {
        wchar_t *path_env = (wchar_t *)calloc((size_t)needed + 1u, sizeof(wchar_t));
        if (path_env != NULL) {
            DWORD got = GetEnvironmentVariableW(L"PATH", path_env, needed);
            bool found = false;
            if (got > 0u && got < needed) {
                DWORD res = SearchPathW(path_env, L"ffmpeg.exe", NULL, out_cap, out_path, NULL);
                found = (res > 0u && res < out_cap);
            }
            free(path_env);
            if (found) {
                return true;
            }
        }
    }

    return false;
}

uint32_t sd_win32_video_has_ffmpeg(void) {
    wchar_t found_path[MAX_PATH * 4u];
    return sd_find_ffmpeg(found_path, (DWORD)(sizeof(found_path) / sizeof(wchar_t)))
        ? 1u
        : 0u;
}

static bool sd_video_spawn_ffmpeg_process(
    const wchar_t *ffmpeg_path,
    const wchar_t *wurl,
    uint32_t width,
    uint32_t height,
    uint32_t preset,
    const wchar_t *aud_pipe_name,
    HANDLE *out_job,
    HANDLE *out_proc,
    HANDLE *out_main_thread,
    HANDLE *out_pipe_rd
) {
    *out_job = NULL;
    *out_proc = NULL;
    *out_main_thread = NULL;
    *out_pipe_rd = NULL;

    const wchar_t *preset_flags =
        L"-fflags +discardcorrupt -probesize 1048576 -analyzeduration 2000000";
    if (preset == 0u) {
        preset_flags =
            L"-fflags +discardcorrupt -probesize 524288 -analyzeduration 1000000";
    } else if (preset >= 2u) {
        preset_flags =
            L"-fflags +discardcorrupt -probesize 2097152 -analyzeduration 3000000";
    }

    size_t aud_len = (aud_pipe_name != NULL) ? wcslen(aud_pipe_name) : 0u;
    size_t cmd_cap = wcslen(ffmpeg_path) + wcslen(wurl) + aud_len + 1024u;
    wchar_t *cmd_line = (wchar_t *)calloc(cmd_cap, sizeof(wchar_t));
    if (cmd_line == NULL) {
        return false;
    }

    int fmt_n = 0;
    if (aud_pipe_name != NULL) {
        /* Primary A/V mode: no -re so waveOut backpressure on aud_pipe naturally paces
           both audio and video at exact 1.0x without drifting off live HLS windows.
           -protocol_whitelist immediately before -i blocks file:// SSRF in .m3u8 playlists
           while still permitting pipe:1 and \\.\pipe\sd_aud_... outputs. */
        fmt_n = _snwprintf_s(
            cmd_line,
            cmd_cap,
            _TRUNCATE,
            L"\"%ls\" -hide_banner -loglevel error -nostdin"
            L" -reconnect 1 -reconnect_streamed 1"
            L" -reconnect_on_network_error 1 -reconnect_on_http_error 4xx,5xx"
            L" -reconnect_delay_max 2 -rw_timeout 15000000"
            L" %ls -protocol_whitelist http,https,tcp,tls,crypto -i \"%ls\""
            L" -map 0:v:0 -an -vf \"scale=%u:%u:flags=bilinear,fps=30\" -f rawvideo -pix_fmt bgra pipe:1"
            L" -map 0:a:0? -vn -f s16le -ac 2 -ar 44100 -y %ls",
            ffmpeg_path,
            preset_flags,
            wurl,
            (unsigned)width,
            (unsigned)height,
            aud_pipe_name
        );
    } else {
        /* Video-only fallback mode: uses -re for 1.0x pacing when no audio stream exists. */
        fmt_n = _snwprintf_s(
            cmd_line,
            cmd_cap,
            _TRUNCATE,
            L"\"%ls\" -hide_banner -loglevel error -nostdin -re"
            L" -reconnect 1 -reconnect_streamed 1"
            L" -reconnect_on_network_error 1 -reconnect_on_http_error 4xx,5xx"
            L" -reconnect_delay_max 2 -rw_timeout 15000000"
            L" %ls -protocol_whitelist http,https,tcp,tls,crypto -i \"%ls\""
            L" -map 0:v:0 -an -vf \"scale=%u:%u:flags=bilinear,fps=30\" -f rawvideo -pix_fmt bgra pipe:1",
            ffmpeg_path,
            preset_flags,
            wurl,
            (unsigned)width,
            (unsigned)height
        );
    }
    if (fmt_n <= 0) {
        free(cmd_line);
        return false;
    }

    HANDLE h_job = NULL;
    HANDLE pipe_rd = NULL;
    HANDLE pipe_wr = NULL;
    HANDLE h_nul = INVALID_HANDLE_VALUE;
    LPPROC_THREAD_ATTRIBUTE_LIST attr_list = NULL;
    bool attr_initialized = false;
    PROCESS_INFORMATION pi;
    memset(&pi, 0, sizeof(pi));

    h_job = CreateJobObjectW(NULL, NULL);
    if (h_job == NULL) {
        goto spawn_fail;
    }
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION jeli;
    memset(&jeli, 0, sizeof(jeli));
    jeli.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if (!SetInformationJobObject(h_job, JobObjectExtendedLimitInformation, &jeli, sizeof(jeli))) {
        goto spawn_fail;
    }

    if (!CreatePipe(&pipe_rd, &pipe_wr, NULL, 1048576u)) {
        goto spawn_fail;
    }
    if (!SetHandleInformation(pipe_wr, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT)) {
        goto spawn_fail;
    }

    SECURITY_ATTRIBUTES sa_nul;
    memset(&sa_nul, 0, sizeof(sa_nul));
    sa_nul.nLength = sizeof(sa_nul);
    sa_nul.bInheritHandle = TRUE;

    h_nul = CreateFileW(
        L"NUL",
        GENERIC_READ | GENERIC_WRITE,
        FILE_SHARE_READ | FILE_SHARE_WRITE,
        &sa_nul,
        OPEN_EXISTING,
        0u,
        NULL
    );

    STARTUPINFOEXW siex;
    memset(&siex, 0, sizeof(siex));
    siex.StartupInfo.cb = sizeof(siex.StartupInfo);
    siex.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    siex.StartupInfo.hStdInput = (h_nul != INVALID_HANDLE_VALUE) ? h_nul : NULL;
    siex.StartupInfo.hStdOutput = pipe_wr;
    siex.StartupInfo.hStdError = (h_nul != INVALID_HANDLE_VALUE) ? h_nul : NULL;

    HANDLE inherit_handles[2];
    DWORD inherit_count = 0u;
    inherit_handles[inherit_count++] = pipe_wr;
    if (h_nul != INVALID_HANDLE_VALUE) {
        inherit_handles[inherit_count++] = h_nul;
    }

    SIZE_T attr_size = 0u;
    DWORD creation_flags = CREATE_NO_WINDOW | CREATE_SUSPENDED;

    (void)InitializeProcThreadAttributeList(NULL, 1u, 0u, &attr_size);
    if (attr_size > 0u) {
        attr_list = (LPPROC_THREAD_ATTRIBUTE_LIST)malloc(attr_size);
        if (attr_list != NULL &&
            InitializeProcThreadAttributeList(attr_list, 1u, 0u, &attr_size)) {
            attr_initialized = true;
            if (UpdateProcThreadAttribute(
                    attr_list,
                    0u,
                    PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
                    inherit_handles,
                    (SIZE_T)inherit_count * sizeof(HANDLE),
                    NULL,
                    NULL
                )) {
                siex.StartupInfo.cb = sizeof(siex);
                siex.lpAttributeList = attr_list;
                creation_flags |= EXTENDED_STARTUPINFO_PRESENT;
            }
        }
    }

    BOOL spawned = CreateProcessW(
        ffmpeg_path,
        cmd_line,
        NULL,
        NULL,
        TRUE,
        creation_flags,
        NULL,
        NULL,
        &siex.StartupInfo,
        &pi
    );
    if (attr_initialized) {
        DeleteProcThreadAttributeList(attr_list);
        attr_initialized = false;
    }
    free(attr_list);
    attr_list = NULL;
    free(cmd_line);
    cmd_line = NULL;
    (void)CloseHandle(pipe_wr);
    pipe_wr = NULL;
    if (h_nul != INVALID_HANDLE_VALUE) {
        (void)CloseHandle(h_nul);
        h_nul = INVALID_HANDLE_VALUE;
    }

    if (!spawned) {
        goto spawn_fail;
    }

    if (!AssignProcessToJobObject(h_job, pi.hProcess)) {
        (void)TerminateProcess(pi.hProcess, 1u);
        goto spawn_fail;
    }

    *out_job = h_job;
    *out_proc = pi.hProcess;
    *out_main_thread = pi.hThread;
    *out_pipe_rd = pipe_rd;
    return true;

spawn_fail:
    if (attr_initialized && attr_list != NULL) {
        DeleteProcThreadAttributeList(attr_list);
    }
    free(attr_list);
    if (pi.hThread != NULL) {
        (void)CloseHandle(pi.hThread);
    }
    if (pi.hProcess != NULL) {
        (void)CloseHandle(pi.hProcess);
    }
    if (h_nul != INVALID_HANDLE_VALUE) {
        (void)CloseHandle(h_nul);
    }
    if (pipe_wr != NULL) {
        (void)CloseHandle(pipe_wr);
    }
    if (pipe_rd != NULL) {
        (void)CloseHandle(pipe_rd);
    }
    if (h_job != NULL) {
        (void)CloseHandle(h_job);
    }
    free(cmd_line);
    return false;
}

static DWORD WINAPI sd_video_reader_thread(LPVOID param) {
    SdVideoReaderCtx *ctx = (SdVideoReaderCtx *)param;
    HANDLE stop_event = (ctx != NULL) ? ctx->stop_event : NULL;
    uint64_t frames_read = 0u;
    bool fallback_attempted = false;

    for (;;) {
        if (InterlockedCompareExchange(&g_video.stop_req, 0, 0) != 0) {
            break;
        }
        if (stop_event != NULL && WaitForSingleObject(stop_event, 0u) == WAIT_OBJECT_0) {
            break;
        }

        AcquireSRWLockShared(&g_video_lock);
        HANDLE pipe = g_video.h_pipe;
        uint8_t *target = g_video.back_buf;
        size_t need = g_video.frame_bytes;
        ReleaseSRWLockShared(&g_video_lock);

        if (pipe == NULL || target == NULL || need == 0u) {
            break;
        }

        size_t filled = 0u;
        bool read_ok = true;
        while (filled < need) {
            if (InterlockedCompareExchange(&g_video.stop_req, 0, 0) != 0) {
                read_ok = false;
                break;
            }
            size_t rem = need - filled;
            DWORD to_read = (rem > 65536u) ? 65536u : (DWORD)rem;
            DWORD got = 0u;
            if (!ReadFile(pipe, target + filled, to_read, &got, NULL) || got == 0u) {
                read_ok = false;
                break;
            }
            filled += (size_t)got;
        }

        if (!read_ok) {
            bool is_stopping = (InterlockedCompareExchange(&g_video.stop_req, 0, 0) != 0) ||
                               (stop_event != NULL &&
                                WaitForSingleObject(stop_event, 0u) == WAIT_OBJECT_0);

            /* Automatic one-shot fallback to video-only mode when FFmpeg exits with
               "[out#1/s16le] Output file does not contain any stream" (-map 0:a:0? on a
               video-only stream) having produced 0 video frames and not stopped. */
            if (!is_stopping &&
                !fallback_attempted &&
                frames_read == 0u &&
                filled == 0u &&
                ctx != NULL &&
                ctx->ffmpeg_path != NULL &&
                ctx->wurl != NULL) {
                fallback_attempted = true;

                HANDLE proc_dup = NULL;
                AcquireSRWLockShared(&g_video_lock);
                if (InterlockedCompareExchange(&g_video.stop_req, 0, 0) == 0 &&
                    g_video.h_pipe == pipe &&
                    g_video.h_proc != NULL) {
                    HANDLE cur_proc = GetCurrentProcess();
                    (void)DuplicateHandle(
                        cur_proc,
                        g_video.h_proc,
                        cur_proc,
                        &proc_dup,
                        SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION,
                        FALSE,
                        0u
                    );
                }
                ReleaseSRWLockShared(&g_video_lock);

                bool should_fallback = false;
                if (proc_dup != NULL) {
                    DWORD wait_rc = WAIT_FAILED;
                    if (stop_event != NULL) {
                        HANDLE waits[2] = { proc_dup, stop_event };
                        wait_rc = WaitForMultipleObjects(2u, waits, FALSE, 1500u);
                    } else {
                        wait_rc = WaitForSingleObject(proc_dup, 1500u);
                    }
                    if (wait_rc == WAIT_OBJECT_0) {
                        DWORD exit_code = 0u;
                        if (GetExitCodeProcess(proc_dup, &exit_code)) {
                            /* FFmpeg 7/8 returns AVERROR(EINVAL) == (DWORD)-22 (0xFFFFFFEAu,
                               or 234u when 8-bit wrapped) specifically when output #1 has no
                               audio streams ("Output file does not contain any stream").
                               Never trigger video-only fallback on generic exit code 1u. */
                            if (exit_code == 0xFFFFFFEAu || exit_code == 234u) {
                                should_fallback = true;
                            }
                        }
                    }
                    (void)CloseHandle(proc_dup);
                }

                is_stopping = (InterlockedCompareExchange(&g_video.stop_req, 0, 0) != 0) ||
                              (stop_event != NULL &&
                               WaitForSingleObject(stop_event, 0u) == WAIT_OBJECT_0);

                if (should_fallback && !is_stopping) {
                    HANDLE new_job = NULL;
                    HANDLE new_proc = NULL;
                    HANDLE new_main_th = NULL;
                    HANDLE new_pipe_rd = NULL;
                    if (sd_video_spawn_ffmpeg_process(
                            ctx->ffmpeg_path,
                            ctx->wurl,
                            ctx->width,
                            ctx->height,
                            ctx->preset,
                            NULL,
                            &new_job,
                            &new_proc,
                            &new_main_th,
                            &new_pipe_rd
                        )) {
                        HANDLE old_job = NULL;
                        HANDLE old_proc = NULL;
                        HANDLE old_pipe = NULL;
                        bool installed = false;

                        AcquireSRWLockExclusive(&g_video_lock);
                        if (InterlockedCompareExchange(&g_video.stop_req, 0, 0) == 0 &&
                            (stop_event == NULL ||
                             WaitForSingleObject(stop_event, 0u) != WAIT_OBJECT_0) &&
                            g_video.h_pipe == pipe &&
                            g_video.back_buf == target) {
                            old_job = g_video.h_job;
                            old_proc = g_video.h_proc;
                            old_pipe = g_video.h_pipe;
                            g_video.h_job = new_job;
                            g_video.h_proc = new_proc;
                            g_video.h_pipe = new_pipe_rd;
                            g_video.state = SD_VIDEO_BUFFERING;
                            installed = true;
                        }
                        ReleaseSRWLockExclusive(&g_video_lock);

                        if (installed) {
                            (void)ResumeThread(new_main_th);
                            (void)CloseHandle(new_main_th);
                            if (old_job != NULL) {
                                (void)TerminateJobObject(old_job, 0u);
                                (void)CloseHandle(old_job);
                            }
                            if (old_proc != NULL) {
                                (void)CloseHandle(old_proc);
                            }
                            if (old_pipe != NULL) {
                                (void)CloseHandle(old_pipe);
                            }
                            continue;
                        }

                        /* Stop raced with fallback launch: tear down the new process cleanly. */
                        (void)TerminateJobObject(new_job, 0u);
                        (void)CloseHandle(new_job);
                        (void)CloseHandle(new_main_th);
                        (void)CloseHandle(new_proc);
                        (void)CloseHandle(new_pipe_rd);
                        break;
                    }
                }
            }

            AcquireSRWLockExclusive(&g_video_lock);
            if (InterlockedCompareExchange(&g_video.stop_req, 0, 0) == 0 &&
                g_video.h_pipe == pipe &&
                g_video.back_buf == target) {
                g_video.state = SD_VIDEO_ERROR;
                if (g_video.h_stop_event != NULL) {
                    (void)SetEvent(g_video.h_stop_event);
                }
            }
            ReleaseSRWLockExclusive(&g_video_lock);
            break;
        }

        AcquireSRWLockExclusive(&g_video_lock);
        bool keep_running = false;
        if (InterlockedCompareExchange(&g_video.stop_req, 0, 0) == 0 &&
            g_video.h_pipe == pipe &&
            g_video.back_buf == target) {
            uint8_t *swap_tmp = g_video.front_buf;
            g_video.front_buf = g_video.back_buf;
            g_video.back_buf = swap_tmp;
            g_video.seq += 1u;
            g_video.state = SD_VIDEO_PLAYING;
            keep_running = true;
        }
        ReleaseSRWLockExclusive(&g_video_lock);
        if (!keep_running) {
            break;
        }
        frames_read += 1u;
    }

    if (ctx != NULL) {
        free(ctx->ffmpeg_path);
        free(ctx->wurl);
        free(ctx);
    }
    return 0u;
}

static bool sd_pipe_read_exact_overlapped(
    HANDLE pipe,
    HANDLE ov_event,
    HANDLE stop_event,
    uint8_t *dst,
    size_t need
) {
    size_t filled = 0u;
    HANDLE waits[2] = { ov_event, stop_event };

    while (filled < need) {
        if (WaitForSingleObject(stop_event, 0u) == WAIT_OBJECT_0) {
            return false;
        }
        (void)ResetEvent(ov_event);
        OVERLAPPED ov;
        memset(&ov, 0, sizeof(ov));
        ov.hEvent = ov_event;

        DWORD to_read = (DWORD)(need - filled);
        DWORD got = 0u;
        BOOL ok = ReadFile(pipe, dst + filled, to_read, NULL, &ov);
        if (ok) {
            if (!GetOverlappedResult(pipe, &ov, &got, FALSE)) {
                return false;
            }
        } else {
            DWORD err = GetLastError();
            if (err == ERROR_IO_PENDING) {
                DWORD w = WaitForMultipleObjects(2u, waits, FALSE, INFINITE);
                if (w == WAIT_OBJECT_0) {
                    if (!GetOverlappedResult(pipe, &ov, &got, FALSE)) {
                        return false;
                    }
                } else {
                    (void)CancelIoEx(pipe, &ov);
                    (void)GetOverlappedResult(pipe, &ov, &got, TRUE);
                    return false;
                }
            } else {
                return false;
            }
        }
        if (got == 0u) {
            return false;
        }
        filled += (size_t)got;
    }
    return true;
}

static DWORD WINAPI sd_video_audio_thread(LPVOID param) {
    SdVideoAudioCtx *ctx = (SdVideoAudioCtx *)param;
    if (ctx == NULL) {
        return 0u;
    }
    HANDLE aud_pipe = ctx->aud_pipe;
    HANDLE stop_event = ctx->stop_event;
    free(ctx);

    if (aud_pipe == NULL || aud_pipe == INVALID_HANDLE_VALUE || stop_event == NULL) {
        return 0u;
    }

    HANDLE ov_event = CreateEventW(NULL, TRUE, FALSE, NULL);
    if (ov_event == NULL) {
        return 0u;
    }

    /* Overlapped ConnectNamedPipe waiting on { ov_event, stop_event } so a stream without
       audio or an immediate video_stop() exits cleanly without ever deadlocking. */
    OVERLAPPED conn_ov;
    memset(&conn_ov, 0, sizeof(conn_ov));
    conn_ov.hEvent = ov_event;

    bool connected = false;
    if (ConnectNamedPipe(aud_pipe, &conn_ov)) {
        connected = true;
    } else {
        DWORD err = GetLastError();
        if (err == ERROR_PIPE_CONNECTED) {
            connected = true;
        } else if (err == ERROR_IO_PENDING) {
            HANDLE conn_waits[2] = { ov_event, stop_event };
            DWORD w = WaitForMultipleObjects(2u, conn_waits, FALSE, INFINITE);
            if (w == WAIT_OBJECT_0) {
                DWORD dummy = 0u;
                connected = (GetOverlappedResult(aud_pipe, &conn_ov, &dummy, FALSE) != FALSE);
            } else {
                DWORD dummy = 0u;
                (void)CancelIoEx(aud_pipe, &conn_ov);
                (void)GetOverlappedResult(aud_pipe, &conn_ov, &dummy, TRUE);
                connected = false;
            }
        }
    }

    if (!connected || WaitForSingleObject(stop_event, 0u) == WAIT_OBJECT_0) {
        (void)CloseHandle(ov_event);
        return 0u;
    }

    int16_t *stage_pcm = (int16_t *)malloc(SD_VIDEO_AUDIO_CHUNK_BYTES);
    int16_t *ring_pcm = (int16_t *)calloc(
        SD_VIDEO_AUDIO_SLOTS * SD_VIDEO_AUDIO_CHUNK_SAMPLES,
        sizeof(int16_t)
    );
    WAVEHDR *hdrs = (WAVEHDR *)calloc(SD_VIDEO_AUDIO_SLOTS, sizeof(WAVEHDR));
    HANDLE wave_event = CreateEventW(NULL, FALSE, FALSE, NULL);
    if (stage_pcm == NULL || ring_pcm == NULL || hdrs == NULL || wave_event == NULL) {
        if (wave_event != NULL) {
            (void)CloseHandle(wave_event);
        }
        free(hdrs);
        free(ring_pcm);
        free(stage_pcm);
        (void)DisconnectNamedPipe(aud_pipe);
        (void)CloseHandle(ov_event);
        return 0u;
    }

    WAVEFORMATEX wfx;
    memset(&wfx, 0, sizeof(wfx));
    wfx.wFormatTag = WAVE_FORMAT_PCM;
    wfx.nChannels = SD_VIDEO_AUDIO_CHANNELS;
    wfx.nSamplesPerSec = SD_VIDEO_AUDIO_SAMPLE_RATE;
    wfx.wBitsPerSample = SD_VIDEO_AUDIO_BITS;
    wfx.nBlockAlign = (WORD)(SD_VIDEO_AUDIO_CHANNELS * (SD_VIDEO_AUDIO_BITS / 8u));
    wfx.nAvgBytesPerSec = SD_VIDEO_AUDIO_SAMPLE_RATE * (DWORD)wfx.nBlockAlign;

    HWAVEOUT hwo = NULL;
    MMRESULT mm = waveOutOpen(
        &hwo,
        WAVE_MAPPER,
        &wfx,
        (DWORD_PTR)wave_event,
        0u,
        CALLBACK_EVENT
    );

    bool audio_dead = (mm != MMSYSERR_NOERROR || hwo == NULL);
    bool ring_safe_to_free = true;

    bool slot_prepared[SD_VIDEO_AUDIO_SLOTS];
    memset(slot_prepared, 0, sizeof(slot_prepared));
    size_t next_slot = 0u;

    LARGE_INTEGER qpc_freq;
    memset(&qpc_freq, 0, sizeof(qpc_freq));
    (void)QueryPerformanceFrequency(&qpc_freq);
    LONGLONG dead_next_tick = 0;

    for (;;) {
        /* Wait for the target waveOut slot to finish BEFORE reading the next PCM chunk
           from aud_pipe so we do not prefetch an extra 40ms ahead of playback. */
        if (!audio_dead && slot_prepared[next_slot]) {
            bool stopping = false;
            bool stalled = false;
            int stall_waits = 0;
            while (((*(const volatile DWORD *)&hdrs[next_slot].dwFlags) & WHDR_DONE) == 0u) {
                if (WaitForSingleObject(stop_event, 0u) == WAIT_OBJECT_0) {
                    stopping = true;
                    break;
                }
                HANDLE wave_waits[2] = { wave_event, stop_event };
                DWORD w = WaitForMultipleObjects(2u, wave_waits, FALSE, 100u);
                if (w == WAIT_OBJECT_0 + 1u) {
                    stopping = true;
                    break;
                }
                if (w == WAIT_TIMEOUT) {
                    stall_waits += 1;
                    if (stall_waits >= 20) {
                        stalled = true;
                        break;
                    }
                }
            }
            if (stopping) {
                break;
            }
            if (stalled) {
                if (!sd_waveout_teardown_ring(&hwo, hdrs, slot_prepared, SD_VIDEO_AUDIO_SLOTS)) {
                    ring_safe_to_free = false;
                }
                audio_dead = true;
                dead_next_tick = 0;
            } else {
                MMRESULT ur = WAVERR_STILLPLAYING;
                for (int tries = 0; tries < 10; ++tries) {
                    ur = waveOutUnprepareHeader(hwo, &hdrs[next_slot], sizeof(WAVEHDR));
                    if (ur != WAVERR_STILLPLAYING) {
                        break;
                    }
                    Sleep(1u);
                }
                if (ur != MMSYSERR_NOERROR) {
                    if (!sd_waveout_teardown_ring(&hwo, hdrs, slot_prepared, SD_VIDEO_AUDIO_SLOTS)) {
                        ring_safe_to_free = false;
                    }
                    audio_dead = true;
                    dead_next_tick = 0;
                } else {
                    slot_prepared[next_slot] = false;
                }
            }
        }

        if (!sd_pipe_read_exact_overlapped(
                aud_pipe,
                ov_event,
                stop_event,
                (uint8_t *)stage_pcm,
                SD_VIDEO_AUDIO_CHUNK_BYTES
            )) {
            break;
        }

        if (audio_dead) {
            /* Audio output device is unavailable or disconnected mid-stream: keep draining
               aud_pipe at ~40ms/chunk so FFmpeg never receives EPIPE and Live TV video
               continues playing smoothly without fast-forwarding or drifting. */
            if (qpc_freq.QuadPart > 0) {
                LARGE_INTEGER now_li;
                (void)QueryPerformanceCounter(&now_li);
                LONGLONG chunk_ticks = qpc_freq.QuadPart / 25; /* 40ms */
                LONGLONG drift_cap = qpc_freq.QuadPart / 5;    /* 200ms */
                if (dead_next_tick == 0 || now_li.QuadPart > dead_next_tick + drift_cap) {
                    dead_next_tick = now_li.QuadPart + chunk_ticks;
                } else {
                    if (now_li.QuadPart < dead_next_tick) {
                        LONGLONG rem_ticks = dead_next_tick - now_li.QuadPart;
                        DWORD rem_ms = (DWORD)((rem_ticks * 1000) / qpc_freq.QuadPart);
                        if (rem_ms > 40u) {
                            rem_ms = 40u;
                        }
                        if (rem_ms > 0u) {
                            if (WaitForSingleObject(stop_event, rem_ms) == WAIT_OBJECT_0) {
                                break;
                            }
                        }
                    }
                    dead_next_tick += chunk_ticks;
                }
            }
            continue;
        }

        int16_t *slot_pcm = ring_pcm + (next_slot * SD_VIDEO_AUDIO_CHUNK_SAMPLES);
        LONG muted = InterlockedCompareExchange(&g_video_muted, 0, 0);
        LONG vol_milli = InterlockedCompareExchange(&g_video_vol_milli, 0, 0);
        if (muted != 0 || vol_milli <= 0) {
            memset(slot_pcm, 0, SD_VIDEO_AUDIO_CHUNK_BYTES);
        } else if (vol_milli >= 1000) {
            memcpy(slot_pcm, stage_pcm, SD_VIDEO_AUDIO_CHUNK_BYTES);
        } else {
            for (size_t s = 0u; s < SD_VIDEO_AUDIO_CHUNK_SAMPLES; ++s) {
                int32_t scaled = ((int32_t)stage_pcm[s] * (int32_t)vol_milli) / 1000;
                if (scaled > 32767) {
                    scaled = 32767;
                } else if (scaled < -32768) {
                    scaled = -32768;
                }
                slot_pcm[s] = (int16_t)scaled;
            }
        }

        memset(&hdrs[next_slot], 0, sizeof(WAVEHDR));
        hdrs[next_slot].lpData = (LPSTR)slot_pcm;
        hdrs[next_slot].dwBufferLength = SD_VIDEO_AUDIO_CHUNK_BYTES;

        if (waveOutPrepareHeader(hwo, &hdrs[next_slot], sizeof(WAVEHDR)) != MMSYSERR_NOERROR) {
            if (!sd_waveout_teardown_ring(&hwo, hdrs, slot_prepared, SD_VIDEO_AUDIO_SLOTS)) {
                ring_safe_to_free = false;
            }
            audio_dead = true;
            dead_next_tick = 0;
            continue;
        }
        slot_prepared[next_slot] = true;

        if (waveOutWrite(hwo, &hdrs[next_slot], sizeof(WAVEHDR)) != MMSYSERR_NOERROR) {
            if (!sd_waveout_teardown_ring(&hwo, hdrs, slot_prepared, SD_VIDEO_AUDIO_SLOTS)) {
                ring_safe_to_free = false;
            }
            audio_dead = true;
            dead_next_tick = 0;
            continue;
        }

        next_slot = (next_slot + 1u) % SD_VIDEO_AUDIO_SLOTS;
    }

    if (hwo != NULL) {
        if (!sd_waveout_teardown_ring(&hwo, hdrs, slot_prepared, SD_VIDEO_AUDIO_SLOTS)) {
            ring_safe_to_free = false;
        }
    }

    if (ring_safe_to_free) {
        (void)CloseHandle(wave_event);
        free(hdrs);
        free(ring_pcm);
    }
    free(stage_pcm);
    (void)DisconnectNamedPipe(aud_pipe);
    (void)CloseHandle(ov_event);
    return 0u;
}

static void sd_video_stop_unlocked_ctl(void) {
    HANDLE h_job = NULL;
    HANDLE h_proc = NULL;
    HANDLE h_pipe = NULL;
    HANDLE h_aud_pipe = NULL;
    HANDLE h_stop_event = NULL;
    HANDLE h_thread = NULL;
    HANDLE h_audio_thread = NULL;

    AcquireSRWLockExclusive(&g_video_lock);
    (void)InterlockedExchange(&g_video.stop_req, 1);
    h_job = g_video.h_job;
    h_proc = g_video.h_proc;
    h_pipe = g_video.h_pipe;
    h_aud_pipe = g_video.h_aud_pipe;
    h_stop_event = g_video.h_stop_event;
    h_thread = g_video.h_thread;
    h_audio_thread = g_video.h_audio_thread;
    g_video.h_job = NULL;
    g_video.h_proc = NULL;
    g_video.h_pipe = NULL;
    g_video.h_aud_pipe = NULL;
    g_video.h_stop_event = NULL;
    g_video.h_thread = NULL;
    g_video.h_audio_thread = NULL;
    /* Keep g_video.seq strictly monotonic across stop/restart cycles! */
    g_video.state = SD_VIDEO_STOPPED;
    ReleaseSRWLockExclusive(&g_video_lock);

    /* Signal stop_event and cancel any pending overlapped audio pipe I/O first. */
    if (h_stop_event != NULL) {
        (void)SetEvent(h_stop_event);
    }
    if (h_aud_pipe != NULL) {
        (void)CancelIoEx(h_aud_pipe, NULL);
    }

    /* Terminating the Job Object kills ffmpeg.exe and closes its stdout & audio pipe ends,
       immediately unblocking ReadFile in both worker threads. */
    if (h_job != NULL) {
        (void)TerminateJobObject(h_job, 0u);
        (void)CloseHandle(h_job);
    }
    if (h_proc != NULL) {
        (void)WaitForSingleObject(h_proc, 1500u);
        (void)CloseHandle(h_proc);
    }

    bool video_joined = true;
    if (h_thread != NULL) {
        (void)CancelSynchronousIo(h_thread);
        DWORD wait_rc = WaitForSingleObject(h_thread, 3000u);
        if (wait_rc != WAIT_OBJECT_0) {
            (void)CancelSynchronousIo(h_thread);
            wait_rc = WaitForSingleObject(h_thread, 1000u);
        }
        video_joined = (wait_rc == WAIT_OBJECT_0);
        (void)CloseHandle(h_thread);
    }
    if (video_joined && h_pipe != NULL) {
        (void)CloseHandle(h_pipe);
    }

    bool audio_joined = true;
    if (h_audio_thread != NULL) {
        if (h_aud_pipe != NULL) {
            (void)CancelIoEx(h_aud_pipe, NULL);
        }
        DWORD wait_rc = WaitForSingleObject(h_audio_thread, 3000u);
        if (wait_rc != WAIT_OBJECT_0 && h_aud_pipe != NULL) {
            (void)CancelIoEx(h_aud_pipe, NULL);
            wait_rc = WaitForSingleObject(h_audio_thread, 1000u);
        }
        audio_joined = (wait_rc == WAIT_OBJECT_0);
        (void)CloseHandle(h_audio_thread);
    }
    if (audio_joined && h_aud_pipe != NULL) {
        (void)CloseHandle(h_aud_pipe);
    }
    if (video_joined && audio_joined && h_stop_event != NULL) {
        (void)CloseHandle(h_stop_event);
    }

    AcquireSRWLockExclusive(&g_video_lock);
    if (video_joined) {
        free(g_video.front_buf);
        free(g_video.back_buf);
    }
    g_video.front_buf = NULL;
    g_video.back_buf = NULL;
    g_video.frame_bytes = 0u;
    g_video.width = 0u;
    g_video.height = 0u;
    g_video.state = SD_VIDEO_STOPPED;
    (void)InterlockedExchange(&g_video.stop_req, 0);
    ReleaseSRWLockExclusive(&g_video_lock);
}

void sd_win32_video_stop(void) {
    AcquireSRWLockExclusive(&g_video_ctl_lock);
    sd_video_stop_unlocked_ctl();
    ReleaseSRWLockExclusive(&g_video_ctl_lock);
}

int32_t sd_win32_video_start(
    const uint8_t *url, size_t url_len,
    uint32_t width, uint32_t height,
    uint32_t preset
) {
    if (url == NULL || url_len < 8u || url_len > 4096u) {
        return 1;
    }
    if (width < 16u || width > 3840u || height < 16u || height > 2160u) {
        return 1;
    }
    uint64_t frame_u64 = (uint64_t)width * (uint64_t)height * 4u;
    if (frame_u64 == 0u || frame_u64 > (32u * 1024u * 1024u)) {
        return 1;
    }

    /* Validate http:// or https://, zero control/whitespace chars, no quotes or backslashes. */
    for (size_t idx = 0u; idx < url_len; ++idx) {
        if (url[idx] <= 0x20u ||
            url[idx] == 0x7Fu ||
            url[idx] == (uint8_t)'"' ||
            url[idx] == (uint8_t)'\\') {
            return 1;
        }
    }
    if (!sd_has_http_scheme_prefix(url, url_len, NULL)) {
        return 1;
    }

    wchar_t ffmpeg_path[MAX_PATH * 4u];
    if (!sd_find_ffmpeg(ffmpeg_path, (DWORD)(sizeof(ffmpeg_path) / sizeof(wchar_t)))) {
        return 2;
    }

    wchar_t *wurl = NULL;
    if (!sd_utf8_to_utf16_z(url, url_len, &wurl, NULL)) {
        return 1;
    }

    AcquireSRWLockExclusive(&g_video_ctl_lock);
    sd_video_stop_unlocked_ctl();

    HANDLE stop_event = NULL;
    HANDLE aud_pipe = INVALID_HANDLE_VALUE;
    uint8_t *front = NULL;
    uint8_t *back = NULL;
    SdVideoReaderCtx *vid_ctx = NULL;
    SdVideoAudioCtx *aud_ctx = NULL;
    HANDLE h_job = NULL;
    HANDLE h_proc = NULL;
    HANDLE h_main_th = NULL;
    HANDLE pipe_rd = NULL;
    HANDLE th_vid = NULL;
    HANDLE th_aud = NULL;

    uint64_t gen = ++g_video_gen;
    wchar_t aud_pipe_name[128];
    int pipe_fmt_n = _snwprintf_s(
        aud_pipe_name,
        sizeof(aud_pipe_name) / sizeof(wchar_t),
        _TRUNCATE,
        L"\\\\.\\pipe\\sd_aud_%lu_%llu",
        (unsigned long)GetCurrentProcessId(),
        (unsigned long long)gen
    );
    if (pipe_fmt_n <= 0) {
        goto fail;
    }

    stop_event = CreateEventW(NULL, TRUE, FALSE, NULL);
    if (stop_event == NULL) {
        goto fail;
    }

    DWORD aud_pipe_mode = PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT;
#ifdef PIPE_REJECT_REMOTE_CLIENTS
    aud_pipe_mode |= PIPE_REJECT_REMOTE_CLIENTS;
#endif
    aud_pipe = CreateNamedPipeW(
        aud_pipe_name,
        PIPE_ACCESS_INBOUND | FILE_FLAG_OVERLAPPED | FILE_FLAG_FIRST_PIPE_INSTANCE,
        aud_pipe_mode,
        1u,
        SD_VIDEO_AUDIO_PIPE_BYTES,
        SD_VIDEO_AUDIO_PIPE_BYTES,
        0u,
        NULL
    );
    if (aud_pipe == INVALID_HANDLE_VALUE) {
        goto fail;
    }

    size_t frame_bytes = (size_t)frame_u64;
    front = (uint8_t *)calloc(1u, frame_bytes);
    back = (uint8_t *)calloc(1u, frame_bytes);
    vid_ctx = (SdVideoReaderCtx *)calloc(1u, sizeof(SdVideoReaderCtx));
    aud_ctx = (SdVideoAudioCtx *)calloc(1u, sizeof(SdVideoAudioCtx));
    if (front == NULL || back == NULL || vid_ctx == NULL || aud_ctx == NULL) {
        goto fail;
    }

    size_t ff_len = wcslen(ffmpeg_path);
    vid_ctx->ffmpeg_path = (wchar_t *)calloc(ff_len + 1u, sizeof(wchar_t));
    if (vid_ctx->ffmpeg_path == NULL) {
        goto fail;
    }
    memcpy(vid_ctx->ffmpeg_path, ffmpeg_path, (ff_len + 1u) * sizeof(wchar_t));
    vid_ctx->wurl = wurl;
    wurl = NULL;
    vid_ctx->width = width;
    vid_ctx->height = height;
    vid_ctx->preset = preset;
    vid_ctx->stop_event = stop_event;

    aud_ctx->aud_pipe = aud_pipe;
    aud_ctx->stop_event = stop_event;

    if (!sd_video_spawn_ffmpeg_process(
            vid_ctx->ffmpeg_path,
            vid_ctx->wurl,
            width,
            height,
            preset,
            aud_pipe_name,
            &h_job,
            &h_proc,
            &h_main_th,
            &pipe_rd
        )) {
        goto fail;
    }

    th_vid = CreateThread(NULL, 0u, sd_video_reader_thread, vid_ctx, CREATE_SUSPENDED, NULL);
    if (th_vid == NULL) {
        (void)TerminateJobObject(h_job, 0u);
        goto fail;
    }
    /* Ownership of vid_ctx has transferred to sd_video_reader_thread. */
    vid_ctx = NULL;

    th_aud = CreateThread(NULL, 0u, sd_video_audio_thread, aud_ctx, CREATE_SUSPENDED, NULL);
    if (th_aud == NULL) {
        (void)TerminateJobObject(h_job, 0u);
        (void)SetEvent(stop_event);
        (void)InterlockedExchange(&g_video.stop_req, 1);
        (void)ResumeThread(th_vid);
        (void)WaitForSingleObject(th_vid, 2000u);
        (void)CloseHandle(th_vid);
        th_vid = NULL;
        (void)InterlockedExchange(&g_video.stop_req, 0);
        goto fail;
    }
    /* Ownership of aud_ctx has transferred to sd_video_audio_thread. */
    aud_ctx = NULL;

    AcquireSRWLockExclusive(&g_video_lock);
    g_video.front_buf = front;
    g_video.back_buf = back;
    g_video.frame_bytes = frame_bytes;
    g_video.width = width;
    g_video.height = height;
    /* Keep g_video.seq strictly monotonic across restarts! */
    g_video.state = SD_VIDEO_BUFFERING;
    g_video.h_job = h_job;
    g_video.h_proc = h_proc;
    g_video.h_pipe = pipe_rd;
    g_video.h_aud_pipe = aud_pipe;
    g_video.h_stop_event = stop_event;
    g_video.h_thread = th_vid;
    g_video.h_audio_thread = th_aud;
    (void)InterlockedExchange(&g_video.stop_req, 0);
    ReleaseSRWLockExclusive(&g_video_lock);

    /* Resume audio thread first so ConnectNamedPipe is ready before ffmpeg starts running. */
    (void)ResumeThread(th_aud);
    (void)ResumeThread(th_vid);
    (void)ResumeThread(h_main_th);
    (void)CloseHandle(h_main_th);
    ReleaseSRWLockExclusive(&g_video_ctl_lock);
    return 0;

fail:
    if (h_main_th != NULL) {
        (void)CloseHandle(h_main_th);
    }
    if (h_proc != NULL) {
        (void)CloseHandle(h_proc);
    }
    if (pipe_rd != NULL) {
        (void)CloseHandle(pipe_rd);
    }
    if (h_job != NULL) {
        (void)CloseHandle(h_job);
    }
    if (vid_ctx != NULL) {
        free(vid_ctx->ffmpeg_path);
        free(vid_ctx->wurl);
        free(vid_ctx);
    }
    free(aud_ctx);
    free(front);
    free(back);
    free(wurl);
    if (aud_pipe != INVALID_HANDLE_VALUE) {
        (void)CloseHandle(aud_pipe);
    }
    if (stop_event != NULL) {
        (void)CloseHandle(stop_event);
    }
    ReleaseSRWLockExclusive(&g_video_ctl_lock);
    return 3;
}

uint64_t sd_win32_video_poll(
    uint64_t last_seq,
    uint8_t *dst,
    size_t dst_cap,
    uint32_t *out_w,
    uint32_t *out_h,
    uint32_t *out_state
) {
    uint64_t ret_seq = last_seq;
    AcquireSRWLockShared(&g_video_lock);
    if (out_w != NULL) {
        *out_w = g_video.width;
    }
    if (out_h != NULL) {
        *out_h = g_video.height;
    }
    if (out_state != NULL) {
        *out_state = g_video.state;
    }
    if (g_video.state == SD_VIDEO_PLAYING &&
        g_video.seq > last_seq &&
        g_video.front_buf != NULL &&
        g_video.frame_bytes > 0u &&
        dst != NULL &&
        dst_cap >= g_video.frame_bytes) {
        memcpy(dst, g_video.front_buf, g_video.frame_bytes);
        ret_seq = g_video.seq;
    }
    ReleaseSRWLockShared(&g_video_lock);
    return ret_seq;
}

/* ========================================================================= */
/* Native Windows WIC Image Decoder (WebP/PNG/JPEG/GIF/BMP/ICO -> RGBA8)     */
/* ========================================================================= */

#define SD_IMG_MAX_INPUT_BYTES (8u * 1024u * 1024u)
#define SD_IMG_MAX_SRC_DIM 4096u
#define SD_IMG_MAX_SCALED_DIM 8192u
#define SD_IMG_MIN_TARGET 16u
#define SD_IMG_MAX_TARGET 256u
#define SD_IMG_DEFAULT_TARGET 96u

#define SD_IMG_FIT_CONTAIN 0u
#define SD_IMG_FIT_COVER_TOP 1u

int32_t sd_win32_decode_image_rgba(
    const uint8_t *data,
    size_t data_len,
    uint32_t target_size,
    uint32_t fit_mode,
    uint32_t *out_w,
    uint32_t *out_h,
    uint64_t *out_tok
) {
    if (out_w != NULL) {
        *out_w = 0u;
    }
    if (out_h != NULL) {
        *out_h = 0u;
    }
    if (out_tok != NULL) {
        *out_tok = 0u;
    }
    if (data == NULL || data_len == 0u || data_len > SD_IMG_MAX_INPUT_BYTES ||
        out_w == NULL || out_h == NULL || out_tok == NULL) {
        return 1;
    }

    uint32_t dim = (target_size == 0u) ? SD_IMG_DEFAULT_TARGET : target_size;
    if (dim < SD_IMG_MIN_TARGET) {
        dim = SD_IMG_MIN_TARGET;
    } else if (dim > SD_IMG_MAX_TARGET) {
        dim = SD_IMG_MAX_TARGET;
    }

    HRESULT hr_co = CoInitializeEx(NULL, COINIT_MULTITHREADED);
    bool need_uninit = SUCCEEDED(hr_co);
    if (FAILED(hr_co) && hr_co != RPC_E_CHANGED_MODE) {
        return 2;
    }

    int32_t rc = 2;
    IWICImagingFactory *fac = NULL;
    IWICStream *stream = NULL;
    IWICBitmapDecoder *dec = NULL;
    IWICBitmapFrameDecode *frame = NULL;
    IWICFormatConverter *pre_conv = NULL;
    IWICBitmapClipper *pre_clipper = NULL;
    IWICBitmapScaler *scaler = NULL;
    IWICBitmapClipper *post_clipper = NULL;
    IWICFormatConverter *out_conv = NULL;
    uint8_t *canvas = NULL;
    uint8_t *scaled_tmp = NULL;

    HRESULT hr = CoCreateInstance(
        &CLSID_WICImagingFactory,
        NULL,
        CLSCTX_INPROC_SERVER,
        &IID_IWICImagingFactory,
        (void **)&fac
    );
    if (FAILED(hr) || fac == NULL) {
        rc = 2;
        goto cleanup;
    }

    hr = IWICImagingFactory_CreateStream(fac, &stream);
    if (FAILED(hr) || stream == NULL) {
        rc = 3;
        goto cleanup;
    }

    hr = IWICStream_InitializeFromMemory(
        stream,
        (WICInProcPointer)(uintptr_t)data,
        (DWORD)data_len
    );
    if (FAILED(hr)) {
        rc = 3;
        goto cleanup;
    }

    hr = IWICImagingFactory_CreateDecoderFromStream(
        fac,
        (IStream *)stream,
        NULL,
        WICDecodeMetadataCacheOnDemand,
        &dec
    );
    if (FAILED(hr) || dec == NULL) {
        rc = 4;
        goto cleanup;
    }

    hr = IWICBitmapDecoder_GetFrame(dec, 0u, &frame);
    if (FAILED(hr) || frame == NULL) {
        rc = 4;
        goto cleanup;
    }

    UINT src_w = 0u;
    UINT src_h = 0u;
    hr = IWICBitmapFrameDecode_GetSize(frame, &src_w, &src_h);
    if (FAILED(hr) || src_w == 0u || src_h == 0u ||
        src_w > SD_IMG_MAX_SRC_DIM || src_h > SD_IMG_MAX_SRC_DIM) {
        rc = 5;
        goto cleanup;
    }

    /* Convert source to premultiplied 32bppPRGBA before Fant resampling so
       anti-aliased transparent edges never bleed black/garbage RGB halos, then
       convert final pixels to straight-alpha GUID_WICPixelFormat32bppRGBA. */
    hr = IWICImagingFactory_CreateFormatConverter(fac, &pre_conv);
    if (FAILED(hr) || pre_conv == NULL) {
        rc = 6;
        goto cleanup;
    }
    hr = IWICFormatConverter_Initialize(
        pre_conv,
        (IWICBitmapSource *)frame,
        &GUID_WICPixelFormat32bppPRGBA,
        WICBitmapDitherTypeNone,
        NULL,
        0.0,
        WICBitmapPaletteTypeCustom
    );
    if (FAILED(hr)) {
        rc = 6;
        goto cleanup;
    }

    size_t canvas_stride = (size_t)dim * 4u;
    size_t canvas_bytes = canvas_stride * (size_t)dim;
    canvas = (uint8_t *)calloc(1u, canvas_bytes);
    if (canvas == NULL) {
        rc = 7;
        goto cleanup;
    }

    hr = IWICImagingFactory_CreateBitmapScaler(fac, &scaler);
    if (FAILED(hr) || scaler == NULL) {
        rc = 6;
        goto cleanup;
    }

    hr = IWICImagingFactory_CreateFormatConverter(fac, &out_conv);
    if (FAILED(hr) || out_conv == NULL) {
        rc = 6;
        goto cleanup;
    }

    if (fit_mode == SD_IMG_FIT_COVER_TOP) {
        uint64_t scaled_w_u64 = dim;
        uint64_t scaled_h_u64 = dim;
        if (src_w <= src_h) {
            scaled_w_u64 = (uint64_t)dim;
            scaled_h_u64 = ((uint64_t)src_h * (uint64_t)dim + (uint64_t)(src_w / 2u)) /
                           (uint64_t)src_w;
            if (scaled_h_u64 < (uint64_t)dim) {
                scaled_h_u64 = (uint64_t)dim;
            }
        } else {
            scaled_h_u64 = (uint64_t)dim;
            scaled_w_u64 = ((uint64_t)src_w * (uint64_t)dim + (uint64_t)(src_h / 2u)) /
                           (uint64_t)src_h;
            if (scaled_w_u64 < (uint64_t)dim) {
                scaled_w_u64 = (uint64_t)dim;
            }
        }

        IWICBitmapSource *final_src = NULL;
        if (scaled_w_u64 > SD_IMG_MAX_SCALED_DIM || scaled_h_u64 > SD_IMG_MAX_SCALED_DIM) {
            /* Guard pathological extreme aspect ratios (>32:1) by pre-clipping source. */
            UINT side = (src_w < src_h) ? src_w : src_h;
            WICRect src_rc;
            src_rc.X = (INT)((src_w - side) / 2u);
            src_rc.Y = (INT)((src_h - side) / 5u);
            src_rc.Width = (INT)side;
            src_rc.Height = (INT)side;

            hr = IWICImagingFactory_CreateBitmapClipper(fac, &pre_clipper);
            if (FAILED(hr) || pre_clipper == NULL) {
                rc = 6;
                goto cleanup;
            }
            hr = IWICBitmapClipper_Initialize(
                pre_clipper,
                (IWICBitmapSource *)pre_conv,
                &src_rc
            );
            if (FAILED(hr)) {
                rc = 6;
                goto cleanup;
            }
            hr = IWICBitmapScaler_Initialize(
                scaler,
                (IWICBitmapSource *)pre_clipper,
                dim,
                dim,
                WICBitmapInterpolationModeFant
            );
            if (FAILED(hr)) {
                rc = 6;
                goto cleanup;
            }
            final_src = (IWICBitmapSource *)scaler;
        } else {
            UINT scaled_w = (UINT)scaled_w_u64;
            UINT scaled_h = (UINT)scaled_h_u64;
            hr = IWICBitmapScaler_Initialize(
                scaler,
                (IWICBitmapSource *)pre_conv,
                scaled_w,
                scaled_h,
                WICBitmapInterpolationModeFant
            );
            if (FAILED(hr)) {
                rc = 6;
                goto cleanup;
            }

            if (scaled_w == dim && scaled_h == dim) {
                final_src = (IWICBitmapSource *)scaler;
            } else {
                WICRect crop_rc;
                crop_rc.X = (INT)((scaled_w - dim) / 2u);
                crop_rc.Y = (INT)((scaled_h - dim) / 5u);
                crop_rc.Width = (INT)dim;
                crop_rc.Height = (INT)dim;

                hr = IWICImagingFactory_CreateBitmapClipper(fac, &post_clipper);
                if (FAILED(hr) || post_clipper == NULL) {
                    rc = 6;
                    goto cleanup;
                }
                hr = IWICBitmapClipper_Initialize(
                    post_clipper,
                    (IWICBitmapSource *)scaler,
                    &crop_rc
                );
                if (FAILED(hr)) {
                    rc = 6;
                    goto cleanup;
                }
                final_src = (IWICBitmapSource *)post_clipper;
            }
        }

        hr = IWICFormatConverter_Initialize(
            out_conv,
            final_src,
            &GUID_WICPixelFormat32bppRGBA,
            WICBitmapDitherTypeNone,
            NULL,
            0.0,
            WICBitmapPaletteTypeCustom
        );
        if (FAILED(hr)) {
            rc = 6;
            goto cleanup;
        }

        hr = IWICFormatConverter_CopyPixels(
            out_conv,
            NULL,
            (UINT)canvas_stride,
            (UINT)canvas_bytes,
            canvas
        );
        if (FAILED(hr)) {
            rc = 6;
            goto cleanup;
        }
    } else {
        /* fit_mode == SD_IMG_FIT_CONTAIN: proportional fit inside dim x dim,
           centered on a transparent (0,0,0,0) RGBA8 canvas. */
        UINT scaled_w = dim;
        UINT scaled_h = dim;
        if (src_w >= src_h) {
            scaled_w = dim;
            uint64_t sh = ((uint64_t)src_h * (uint64_t)dim + (uint64_t)(src_w / 2u)) /
                          (uint64_t)src_w;
            if (sh < 1u) {
                sh = 1u;
            } else if (sh > (uint64_t)dim) {
                sh = (uint64_t)dim;
            }
            scaled_h = (UINT)sh;
        } else {
            scaled_h = dim;
            uint64_t sw = ((uint64_t)src_w * (uint64_t)dim + (uint64_t)(src_h / 2u)) /
                          (uint64_t)src_h;
            if (sw < 1u) {
                sw = 1u;
            } else if (sw > (uint64_t)dim) {
                sw = (uint64_t)dim;
            }
            scaled_w = (UINT)sw;
        }

        hr = IWICBitmapScaler_Initialize(
            scaler,
            (IWICBitmapSource *)pre_conv,
            scaled_w,
            scaled_h,
            WICBitmapInterpolationModeFant
        );
        if (FAILED(hr)) {
            rc = 6;
            goto cleanup;
        }

        hr = IWICFormatConverter_Initialize(
            out_conv,
            (IWICBitmapSource *)scaler,
            &GUID_WICPixelFormat32bppRGBA,
            WICBitmapDitherTypeNone,
            NULL,
            0.0,
            WICBitmapPaletteTypeCustom
        );
        if (FAILED(hr)) {
            rc = 6;
            goto cleanup;
        }

        if (scaled_w == dim && scaled_h == dim) {
            hr = IWICFormatConverter_CopyPixels(
                out_conv,
                NULL,
                (UINT)canvas_stride,
                (UINT)canvas_bytes,
                canvas
            );
            if (FAILED(hr)) {
                rc = 6;
                goto cleanup;
            }
        } else {
            size_t row_bytes = (size_t)scaled_w * 4u;
            size_t tmp_bytes = row_bytes * (size_t)scaled_h;
            scaled_tmp = (uint8_t *)malloc(tmp_bytes);
            if (scaled_tmp == NULL) {
                rc = 7;
                goto cleanup;
            }
            hr = IWICFormatConverter_CopyPixels(
                out_conv,
                NULL,
                (UINT)row_bytes,
                (UINT)tmp_bytes,
                scaled_tmp
            );
            if (FAILED(hr)) {
                rc = 6;
                goto cleanup;
            }
            uint32_t off_x = (dim - scaled_w) / 2u;
            uint32_t off_y = (dim - scaled_h) / 2u;
            for (uint32_t row = 0u; row < scaled_h; ++row) {
                uint8_t *dst_row =
                    canvas + (((size_t)(off_y + row) * (size_t)dim) + (size_t)off_x) * 4u;
                const uint8_t *src_row = scaled_tmp + (size_t)row * row_bytes;
                memcpy(dst_row, src_row, row_bytes);
            }
        }
    }

    uint64_t tok = sd_tok_store(canvas, canvas_bytes, false);
    canvas = NULL; /* Ownership transferred to sd_tok_store (or freed on failure). */
    if (tok == 0u) {
        rc = 8;
        goto cleanup;
    }

    *out_w = dim;
    *out_h = dim;
    *out_tok = tok;
    rc = 0;

cleanup:
    free(scaled_tmp);
    free(canvas);
    if (out_conv != NULL) {
        (void)IWICFormatConverter_Release(out_conv);
    }
    if (post_clipper != NULL) {
        (void)IWICBitmapClipper_Release(post_clipper);
    }
    if (scaler != NULL) {
        (void)IWICBitmapScaler_Release(scaler);
    }
    if (pre_clipper != NULL) {
        (void)IWICBitmapClipper_Release(pre_clipper);
    }
    if (pre_conv != NULL) {
        (void)IWICFormatConverter_Release(pre_conv);
    }
    if (frame != NULL) {
        (void)IWICBitmapFrameDecode_Release(frame);
    }
    if (dec != NULL) {
        (void)IWICBitmapDecoder_Release(dec);
    }
    if (stream != NULL) {
        (void)IWICStream_Release(stream);
    }
    if (fac != NULL) {
        (void)IWICImagingFactory_Release(fac);
    }
    if (need_uninit) {
        CoUninitialize();
    }
    return rc;
}
