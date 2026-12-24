export type Role = "admin" | "member";
export type Company = { id: string; name: string; role: Role };

/** The companies a person belongs to now, with their role in each. */
export async function listCompanies(db: D1Database, userId: string): Promise<Company[]> {
	const { results } = await db
		.prepare(
			`SELECT o.id, o.name, m.role FROM member m
			 JOIN organization o ON o.id = m.organizationId
			 WHERE m.userId = ? ORDER BY o.name, o.id`,
		)
		.bind(userId)
		.all<Company>();
	return results;
}

/** A person's current place in one company, or null if they are not (or no longer) in it. */
export async function findMembership(db: D1Database, userId: string, companyId: string): Promise<Company | null> {
	const company = await db
		.prepare(
			`SELECT o.id, o.name, m.role FROM member m
			 JOIN organization o ON o.id = m.organizationId
			 WHERE m.userId = ? AND m.organizationId = ?`,
		)
		.bind(userId, companyId)
		.first<Company>();
	// A role this server doesn't know gives no access, rather than being guessed at.
	return company?.role === "admin" || company?.role === "member" ? company : null;
}

export type Member = { name: string; email: string; role: string };

/** One page of a company's members, by email address, starting after the given one. */
export async function listMembers(db: D1Database, companyId: string, limit: number, after = ""): Promise<Member[]> {
	const { results } = await db
		.prepare(
			`SELECT u.name, u.email, m.role FROM member m
			 JOIN user u ON u.id = m.userId
			 WHERE m.organizationId = ? AND u.email > ? ORDER BY u.email LIMIT ?`,
		)
		.bind(companyId, after, limit)
		.all<Member>();
	return results;
}

/**
 * Gives a person with no company a personal one, as its admin. The IDs come
 * from the user ID and both rows are written in one batch, which D1 runs as a
 * transaction, so two sign-ins at the same moment still make one company.
 */
export async function ensurePersonalCompany(db: D1Database, userId: string): Promise<void> {
	const id = `personal-${userId}`;
	const now = new Date().toISOString();
	const hasNoCompany = "NOT EXISTS (SELECT 1 FROM member WHERE userId = ?2)";
	await db.batch([
		db
			.prepare(
				`INSERT OR IGNORE INTO organization (id, name, slug, createdAt)
				 SELECT ?1, name || '''s company', ?1, ?3 FROM user WHERE id = ?2 AND ${hasNoCompany}`,
			)
			.bind(id, userId, now),
		db
			.prepare(
				`INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt)
				 SELECT ?1, ?1, ?2, 'admin', ?3 WHERE ${hasNoCompany}`,
			)
			.bind(id, userId, now),
	]);
}
