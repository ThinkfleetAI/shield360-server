// SHIELD: email connectors — fake Microsoft Graph and Gmail services (see the header below). A .js file so jest does not treat it as a suite.
"use strict";
// SHIELD: email connectors — fake Microsoft Graph and Gmail services for the
// tests. Every provider call the connectors make goes through an injected
// transport (connectors/http.ts); these answer it in memory, so no test
// reaches Microsoft or Google. Each records the calls it got.
Object.defineProperty(exports, "__esModule", { value: true });
exports.SAFE_HTML = exports.PHISH_HTML = exports.tokenWithRoles = void 0;
exports.fakeGraph = fakeGraph;
exports.fakeGmail = fakeGmail;
const json = (status, body, headers = {}) => ({ status, headers: new Headers({ "content-type": "application/json", ...headers }), text: body === undefined ? "" : JSON.stringify(body) });
const parseBody = (init) => {
    if (typeof init.body !== "string")
        return undefined;
    try {
        return JSON.parse(init.body);
    }
    catch {
        return Object.fromEntries(new URLSearchParams(init.body));
    }
};
const headersOf = (init) => Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
/** An app-only token whose roles claim names the granted permissions. */
const tokenWithRoles = (roles) => `h.${Buffer.from(JSON.stringify({ roles })).toString("base64url")}.s`;
exports.tokenWithRoles = tokenWithRoles;
function fakeGraph(opts = {}) {
    const state = {
        roles: opts.roles ?? ["Mail.Read", "User.ReadBasic.All"],
        tokenStatus: 200,
        users: opts.users ?? [
            { id: "11111111-1111-1111-1111-111111111111", mail: "Alice@Acme.com" },
            { id: "22222222-2222-2222-2222-222222222222", mail: "bob@acme.com" },
        ],
        subscriptions: new Map(),
        messages: new Map(),
        folders: new Map(),
        delta: [],
        throttleNext: 0,
        failRenew: false,
        calls: [],
        seq: 0,
    };
    const transport = async (url, init) => {
        const method = (init.method || "GET").toUpperCase();
        const body = parseBody(init);
        state.calls.push({ method, url, body, headers: headersOf(init) });
        if (state.throttleNext > 0) {
            state.throttleNext--;
            return json(429, { error: { code: "TooManyRequests" } }, { "retry-after": "1" });
        }
        const u = new URL(url);
        if (u.hostname === "login.microsoftonline.com") {
            if (state.tokenStatus !== 200)
                return json(state.tokenStatus, { error: "unauthorized_client", error_description: "AADSTS700016: app not found" });
            return json(200, { access_token: (0, exports.tokenWithRoles)(state.roles), expires_in: 3600 });
        }
        const path = decodeURIComponent(u.pathname.replace(/^\/v1\.0/, ""));
        if (method === "GET" && path === "/users")
            return json(200, { value: state.users });
        if (method === "POST" && path === "/subscriptions") {
            const id = `sub-${++state.seq}`;
            state.subscriptions.set(id, body);
            return json(201, { id, expirationDateTime: body.expirationDateTime });
        }
        let m = /^\/subscriptions\/(.+)$/.exec(path);
        if (m) {
            if (!state.subscriptions.has(m[1]))
                return json(404, { error: { code: "ResourceNotFound" } });
            if (method === "DELETE") {
                state.subscriptions.delete(m[1]);
                return json(204, undefined);
            }
            if (state.failRenew)
                return json(500, { error: { code: "InternalServerError" } });
            const sub = state.subscriptions.get(m[1]);
            sub.expirationDateTime = body.expirationDateTime;
            return json(200, { id: m[1], expirationDateTime: sub.expirationDateTime });
        }
        m = /^\/users\/([^/]+)\/mailFolders\/inbox\/messages\/delta$/.exec(path);
        if (m) {
            const ids = state.delta.splice(0);
            return json(200, { value: [...ids.map((id) => ({ id })), { id: "gone", "@removed": { reason: "deleted" } }], "@odata.deltaLink": `https://graph.microsoft.com/v1.0/users/${m[1]}/mailFolders/inbox/messages/delta?$deltatoken=t${++state.seq}` });
        }
        m = /^\/users\/([^/]+)\/mailFolders$/.exec(path);
        if (m) {
            if (method === "GET") {
                const id = state.folders.get(m[1]);
                return json(200, { value: id ? [{ id }] : [] });
            }
            const id = `folder-${++state.seq}`;
            state.folders.set(m[1], id);
            return json(201, { id });
        }
        m = /^\/users\/([^/]+)\/messages\/([^/]+)\/attachments$/.exec(path);
        if (m)
            return json(200, { value: state.messages.get(m[2])?.attachments ?? [] });
        m = /^\/users\/([^/]+)\/messages\/([^/]+)\/move$/.exec(path);
        if (m) {
            const msg = state.messages.get(m[2]);
            if (!msg)
                return json(404, { error: { code: "ErrorItemNotFound" } });
            msg.folder = body.destinationId;
            return json(201, { id: msg.id });
        }
        m = /^\/users\/([^/]+)\/messages\/([^/]+)$/.exec(path);
        if (m) {
            const msg = state.messages.get(m[2]);
            if (!msg)
                return json(404, { error: { code: "ErrorItemNotFound" } });
            if (method === "PATCH") {
                msg.categories = body.categories;
                return json(200, { id: msg.id });
            }
            return json(200, {
                id: msg.id,
                internetMessageId: msg.internetMessageId,
                subject: msg.subject,
                from: { emailAddress: { name: msg.fromName ?? "", address: msg.from } },
                replyTo: [],
                body: { contentType: "html", content: msg.html },
                internetMessageHeaders: msg.headers ?? [],
                hasAttachments: !!msg.attachments?.length,
                meetingMessageType: null,
                categories: msg.categories,
            });
        }
        return json(404, { error: { code: "UnknownPath", message: path } });
    };
    return { state, transport, deps: { transport, sleep: async () => undefined } };
}
function fakeGmail(opts = {}) {
    const state = {
        users: opts.users ?? [{ id: "g1", primaryEmail: "carol@acme.com" }],
        writeAuthorized: opts.writeAuthorized ?? false,
        delegationAuthorized: true,
        watches: new Map(),
        history: new Map(),
        historyId: 100,
        messages: new Map(),
        labels: new Map(),
        calls: [],
        tokens: [],
    };
    const transport = async (url, init) => {
        const method = (init.method || "GET").toUpperCase();
        const body = parseBody(init);
        state.calls.push({ method, url, body, headers: headersOf(init) });
        const u = new URL(url);
        if (u.hostname === "oauth2.googleapis.com") {
            const assertion = String(body.assertion);
            const claims = JSON.parse(Buffer.from(assertion.split(".")[1], "base64url").toString("utf8"));
            state.tokens.push({ scope: claims.scope, sub: claims.sub });
            if (!state.delegationAuthorized || (claims.scope.includes("gmail.modify") && !state.writeAuthorized))
                return json(401, { error: "unauthorized_client", error_description: "Client is unauthorized to retrieve access tokens using this method." });
            return json(200, { access_token: `tok:${claims.sub}`, expires_in: 3600 });
        }
        if (u.hostname === "admin.googleapis.com")
            return json(200, { users: state.users });
        const path = decodeURIComponent(u.pathname.replace(/^\/gmail\/v1/, ""));
        let m = /^\/users\/([^/]+)\/watch$/.exec(path);
        if (m) {
            state.watches.set(m[1], body);
            return json(200, { historyId: String(state.historyId), expiration: String(Date.now() + 7 * 86400000) });
        }
        m = /^\/users\/([^/]+)\/stop$/.exec(path);
        if (m) {
            state.watches.delete(m[1]);
            return json(204, undefined);
        }
        m = /^\/users\/([^/]+)\/profile$/.exec(path);
        if (m)
            return json(200, { historyId: String(state.historyId) });
        m = /^\/users\/([^/]+)\/history$/.exec(path);
        if (m) {
            const start = Number(u.searchParams.get("startHistoryId"));
            if (start < 50)
                return json(404, { error: { code: 404, message: "Requested entity was not found." } });
            const ids = state.history.get(m[1]) ?? [];
            state.history.set(m[1], []);
            return json(200, { history: ids.map((id) => ({ messagesAdded: [{ message: { id } }] })), historyId: String(++state.historyId) });
        }
        m = /^\/users\/([^/]+)\/labels$/.exec(path);
        if (m) {
            const list = state.labels.get(m[1]) ?? [];
            if (method === "GET")
                return json(200, { labels: list });
            const label = { id: `Label_${list.length + 1}`, name: body.name };
            state.labels.set(m[1], [...list, label]);
            return json(200, label);
        }
        m = /^\/users\/([^/]+)\/messages\/([^/]+)\/modify$/.exec(path);
        if (m) {
            const msg = state.messages.get(m[2]);
            if (!msg)
                return json(404, { error: { code: 404 } });
            const b = body;
            msg.labels = [...msg.labels.filter((l) => !b.removeLabelIds.includes(l)), ...b.addLabelIds];
            return json(200, { id: msg.id, labelIds: msg.labels });
        }
        m = /^\/users\/([^/]+)\/messages\/([^/]+)$/.exec(path);
        if (m) {
            const msg = state.messages.get(m[2]);
            if (!msg)
                return json(404, { error: { code: 404 } });
            return json(200, {
                id: msg.id,
                labelIds: msg.labels,
                payload: {
                    mimeType: "multipart/mixed",
                    headers: [
                        { name: "From", value: msg.from },
                        { name: "Subject", value: msg.subject },
                        { name: "Message-ID", value: msg.messageId },
                        ...(msg.authResults ? [{ name: "Authentication-Results", value: msg.authResults }] : []),
                        { name: "X-Secret-Header", value: "never-kept" },
                    ],
                    parts: [
                        { mimeType: "multipart/alternative", parts: [{ mimeType: "text/plain", body: { data: Buffer.from("plain").toString("base64url") } }, { mimeType: "text/html", body: { data: Buffer.from(msg.html).toString("base64url") } }] },
                        { mimeType: "application/octet-stream", filename: "invoice.pdf.exe", body: { size: 1234, attachmentId: "att1" } },
                    ],
                },
            });
        }
        return json(404, { error: { code: 404, message: path } });
    };
    return { state, transport, deps: { transport, sleep: async () => undefined } };
}
/** A phishing email: a link whose text shows one site but goes to a lookalike, from a sender that failed DMARC. */
exports.PHISH_HTML = '<p>Your mailbox is full. Contact alice@acme.com or call 555-123-4567.</p><a href="https://login-micros0ft-secure.top/verify?u=alice">https://login.microsoftonline.com</a><img src="cid:x">';
exports.SAFE_HTML = "<p>Lunch at noon?</p>";
