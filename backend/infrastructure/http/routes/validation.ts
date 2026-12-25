const ENTITY_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;

export function isValidEntityId(id: string): boolean {
	return ENTITY_ID_RE.test(id);
}
