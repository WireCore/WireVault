// Container healthcheck: exit 0 only for 200 and {"status":"ok"} from /health.
const port = process.env.SERVER_PORT || '80';
try {
	const res = await fetch(`http://127.0.0.1:${port}/health`, {
		signal: AbortSignal.timeout(4000),
	});
	const body = await res.text();
	process.exit(res.status === 200 && body === '{"status":"ok"}' ? 0 : 1);
} catch {
	process.exit(1);
}
