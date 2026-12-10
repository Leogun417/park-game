export function createGameApi(getTokens) {
    async function request(path, options = {}) {
        const headers = new Headers({ 'Content-Type': 'application/json' });
        const { token, adminToken } = getTokens();
        const useAdmin = path.startsWith('/api/admin/') && path !== '/api/admin/login';
        const credential = useAdmin ? adminToken : token;
        if (credential)
            headers.set('Authorization', 'Bearer ' + credential);
        const response = await fetch(path, {
            method: options.method || 'GET',
            headers,
            body: options.body ? JSON.stringify(options.body) : undefined
        });
        let data = {};
        try {
            data = await response.json();
        }
        catch { /* Some responses have no body. */ }
        if (!response.ok) {
            const message = data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
                ? data.error : '请求失败 ' + response.status;
            throw new Error(message);
        }
        return data;
    }
    async function readCore() {
        const [account, fleet, lots] = await Promise.all([
            request('/api/me'), request('/api/cars'), request('/api/slots')
        ]);
        return { account, fleet, lots };
    }
    async function readAll() {
        const [core, rank, ledger, messages, feed, history, shop] = await Promise.all([
            readCore(), request('/api/leaderboard'), request('/api/ledger'), request('/api/messages'),
            request('/api/feed'), request('/api/parking-history'), request('/api/shop')
        ]);
        return { ...core, rank, ledger, messages, feed, history, shop };
    }
    return { request, readCore, readAll };
}
