import prisma from "@/lib/prisma";
import { describeDatabaseTargetViolation, findDatabaseTargetViolations } from "./database-target";

/**
 * SHIELD: report configs saved before the one-database-one-project rule, at
 * startup. Nothing is changed: moving a project's data is a decision for an
 * operator, but it must not go unnoticed.
 */
export async function reportDatabaseTargetViolations(log: (line: string) => void = console.warn): Promise<number> {
	const configs = await prisma.databaseConfig.findMany({
		select: { id: true, name: true, projectId: true, environment: true, host: true, port: true, database: true },
	});
	const violations = findDatabaseTargetViolations(configs);
	for (const violation of violations) log(`⚠️  Tenancy: ${describeDatabaseTargetViolation(violation)}`);
	return violations.length;
}
