import { apiFetch } from './http';

/// SIEM webhooks of an org (owners and admins) or, without `orgId`, of the
/// instance (instance admin). Creating, switching and deleting need a fresh
/// session (403 A-RA).

export type WebhookDeliveryDto = {
	id: string;
	kind: string;
	// `pending`, `delivered` or `failed` (given up).
	state: string;
	attempts: number;
	// The HTTP status of the last attempt, or the class of its error.
	status: number | null;
	error: string | null;
	lastAt: string | null;
	nextAt: string | null;
	createdAt: string;
};
export type WebhookDto = {
	id: string;
	url: string;
	enabled: boolean;
	failingSince: string | null;
	createdAt: string;
	deliveries: WebhookDeliveryDto[];
};

const base = (orgId?: string) =>
	orgId
		? `/api/v1/orgs/${encodeURIComponent(orgId)}/webhooks`
		: '/api/v1/admin/webhooks';
const one = (orgId: string | undefined, id: string) =>
	`${base(orgId)}/${encodeURIComponent(id)}`;

export const listWebhooks = (orgId?: string) =>
	apiFetch<WebhookDto[]>(base(orgId));

/// The secret comes this once. 400 WH-URL / WH-DNS / WH-PRIV, 409 WH-LIM.
export const createWebhook = (orgId: string | undefined, url: string) =>
	apiFetch<WebhookDto & { secret: string }>(base(orgId), {
		method: 'POST',
		body: { url },
	});

export const setWebhookEnabled = (
	orgId: string | undefined,
	id: string,
	enabled: boolean
) => apiFetch<void>(one(orgId, id), { method: 'PATCH', body: { enabled } });

export const deleteWebhook = (orgId: string | undefined, id: string) =>
	apiFetch<void>(one(orgId, id), { method: 'DELETE' });

/// Sends a test event at once; answers its delivery.
export const testWebhook = (orgId: string | undefined, id: string) =>
	apiFetch<WebhookDeliveryDto>(`${one(orgId, id)}/test`, { method: 'POST' });
