export async function requestWithSession(url, method, data, token, onRenew, requestFetch = fetch) {
  const request = sessionToken => requestFetch(url, {
    method,
    headers: method === 'GET' ? {} : { 'Content-Type': 'application/json', 'X-Monitor-Token': sessionToken },
    body: data ? JSON.stringify(data) : undefined,
  });
  let response = await request(token);
  if (method !== 'GET' && response.status === 403) {
    const bootstrap = await requestFetch('/api/bootstrap', { cache: 'no-store' });
    if (bootstrap.ok) {
      const session = await bootstrap.json();
      onRenew(session.token);
      response = await request(session.token);
    }
  }
  return response;
}
