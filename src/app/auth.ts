import NextAuth, { AuthOptions } from "next-auth";
import GoogleProvider from "next-auth/providers/google";
import GithubProvider from "next-auth/providers/github";
import CredentialsProvider from "next-auth/providers/credentials";
import { PrismaAdapter } from "@next-auth/prisma-adapter";
import { PrismaClient } from "@prisma/client";
import asaw from "@/utils/asaw";
import {
	createNewUser,
	createFederatedUser,
	getUserByEmail,
	updateUser,
	doesPasswordMatches,
	getUserById,
} from "@/lib/user";
import { usesBase316 } from "@/lib/base316/config";
// SHIELD: demo — the read-only public demo sign-in.
import { DEMO_PROVIDER_ID } from "@/lib/demo/provider";
import { demoEnabled, isDemoAccountId, isDemoColleagueId } from "@/lib/demo/config";
import { isRetiredDemoToken, markDemoSignIn } from "@/lib/demo/session";
import {
	ssoClientId,
	ssoClientSecret,
	ssoConfigured,
	ssoIssuer,
	ssoScopes,
} from "@/lib/sso/config";

const prisma = new PrismaClient();

// Create a custom adapter that normalizes emails
function createNormalizedEmailAdapter(p: PrismaClient) {
	const baseAdapter = PrismaAdapter(p);
	return {
		...baseAdapter,
		async createUser(user: any) {
			// Normalize email before creating user
			if (user.email) {
				user.email = user.email.toLowerCase().trim();
			}
			return baseAdapter.createUser!(user);
		},
		async getUserByEmail(email: string) {
			// Normalize email before lookup
			const normalizedEmail = email.toLowerCase().trim();
			return baseAdapter.getUserByEmail!(normalizedEmail);
		},
	};
}

/**
 * Sign-ins, failed sign-ins and sign-outs, for the audit log. A failed attempt
 * is placed in the organisation of the account it targeted, so its admins see
 * it; the password is never recorded.
 */
async function recordAuthEvent(
	action: string,
	userId: string | undefined,
	email: string | undefined,
	outcome: "success" | "failed",
	req?: { headers?: Record<string, unknown> },
	reason?: string,
	/** For somebody refused admission, who has no membership to look up. */
	organisationId?: string
) {
	try {
		const { writeAuditEvent } = await import("@/lib/audit/record");
		const prismaClient = (await import("@/lib/prisma")).default;
		const membership = userId
			? await prismaClient.organisationUser.findFirst({
					where: { userId, isCurrent: true },
					select: { organisationId: true },
				})
			: null;
		const header = (name: string) => {
			const value = req?.headers?.[name];
			return typeof value === "string" ? value : undefined;
		};
		const headers = new Headers();
		const forwarded = header("x-forwarded-for");
		const agent = header("user-agent");
		if (forwarded) headers.set("x-forwarded-for", forwarded);
		if (agent) headers.set("user-agent", agent);
		await writeAuditEvent(
			{ category: "auth", action, outcome, metadata: { reason } },
			{
				actorType: "user",
				actorId: userId,
				actorEmail: email?.toLowerCase().trim().slice(0, 256),
				organisationId: membership?.organisationId ?? organisationId,
			},
			new Request("http://audit.local/", { headers })
		);
	} catch {
		// Recording must never stand in the way of signing in.
	}
}

function recordSignIn(
	email: string | undefined,
	userId: string | undefined,
	outcome: "success" | "failed",
	req?: { headers?: Record<string, unknown> },
	method?: string
) {
	return recordAuthEvent("auth.sign-in", userId, email, outcome, req, method);
}

export const authOptions = {
	adapter: createNormalizedEmailAdapter(prisma),
	callbacks: {
		async jwt({ token, account, user, profile, trigger }) {
			if (account?.provider === "sso" && user?.id) {
				try {
					const { applyMembership } = await import("@/lib/sso/provision");
					await applyMembership(user.id, (profile || {}) as Record<string, unknown>);
				} catch (error) {
					// They are already signed in by this point, and admission
					// was granted. Failing here would strand them mid-flow.
					console.error("Applying the mapped role after sign-in failed:", error);
				}
			}

			// Persist the OAuth access_token and or the user id to the token right after signin
			if (account) {
				token.accessToken = account.access_token;
			}

			// SHIELD: operator console — whether this sign-in proved a second factor (lib/ops/mfa.ts), set once when it begins.
			if (account) {
				const { signInUsedMfa } = await import("@/lib/ops/mfa");
				token.mfa = signInUsedMfa(account.provider, profile);
			}

			if (user?.id) {
				token.id = user.id;
				// SHIELD: SAML and SCIM — when this session began, so a later
				// revocation (SCIM deprovisioning) can end it. See lib/sso/sessions.ts.
				token.signedInAt = Date.now();
			}
			// SHIELD: demo — the demo's colleague accounts are never signed in as.
			if (isDemoColleagueId(token.id)) {
				return null;
			}

			// SHIELD: demo — a demo session ends once the demo is off or names another user.
			markDemoSignIn(token, account?.provider);
			if (isRetiredDemoToken(token)) {
				return null;
			}

			// The Base316 session this sign-in produced. Carried on the token so
			// the billing, subscription and team screens can call Base316 as the
			// person looking at them, rather than with a shared key.
			const signedIn = user as { base316Token?: string; base316UserId?: string } | undefined;
			if (signedIn?.base316Token) {
				token.base316Token = signedIn.base316Token;
				token.base316UserId = signedIn.base316UserId;
			}

			// Handle explicit session update requests (e.g., after completing onboarding)
			if (trigger === "update" && token?.id) {
				try {
					const [, existingUser] = await asaw(
						getUserById({ id: token.id as string })
					);

					if (!existingUser) {
						return null;
					}
					// SHIELD: SAML and SCIM — a revoked session cannot be refreshed either.
					const { isSessionRevoked } = await import("@/lib/sso/sessions");
					if (isSessionRevoked(token, (existingUser as { sessionsRevokedAt?: Date | null }).sessionsRevokedAt)) {
						return null;
					}

					// Update hasCompletedOnboarding status from database
					token.hasCompletedOnboarding = existingUser.hasCompletedOnboarding;
				} catch (error) {
					console.error("Database error during JWT update:", error);
				}
			}

		// Validate that the user still exists in the database for existing tokens
		// This prevents issues when starting with a fresh database but stale cookies
		if (token?.id && !user && trigger !== "update") {
			try {
				const [, existingUser] = await asaw(
					getUserById({ id: token.id as string })
				);

				// If user doesn't exist in database, invalidate the token
				if (!existingUser) {
					return null;
				}
				// SHIELD: SAML and SCIM — a session begun before the user's
				// sessions were revoked ends here.
				const { isSessionRevoked } = await import("@/lib/sso/sessions");
				if (isSessionRevoked(token, (existingUser as { sessionsRevokedAt?: Date | null }).sessionsRevokedAt)) {
					return null;
				}

				// Update hasCompletedOnboarding status on every token refresh
				token.hasCompletedOnboarding = existingUser.hasCompletedOnboarding;
			} catch (error) {
				// If there's a database connection error during startup,
				// allow the token to pass through to avoid blocking the app
				// The error will be handled at the application level
				console.error("Database error during JWT validation:", error);
			}
		}

		// Set initial hasCompletedOnboarding for new users or OAuth logins
		// For OAuth logins, the user object doesn't include custom fields, so fetch from database
		if (user && token?.id) {
			try {
				const [, existingUser] = await asaw(
					getUserById({ id: token.id as string })
				);
				
				if (existingUser) {
					// Use the value from database (handles OAuth logins correctly)
					token.hasCompletedOnboarding = existingUser.hasCompletedOnboarding;
				} else {
					// Fallback for brand new users (credentials provider during registration)
					token.hasCompletedOnboarding = (user as any).hasCompletedOnboarding ?? false;
				}
			} catch (error) {
				// Fallback to user object value if database query fails
				console.error("Database error during JWT user setup:", error);
				token.hasCompletedOnboarding = (user as any).hasCompletedOnboarding ?? false;
			}
		}

			return token;
		},
		signIn: async ({ user, account, profile }) => {
			if (!user.email) {
				return false;
			}
			// SHIELD: demo — the demo's colleague accounts are never signed in as.
			if (isDemoColleagueId(user.id)) {
				await recordSignIn(undefined, undefined, "failed", undefined, `${account?.provider ?? "unknown"}_demo_colleague`);
				return false;
			}

			// SHIELD: security — Google, GitHub and OIDC sign-ins are matched to
			// accounts by email, so the provider must have verified it
			// (lib/federated-email.ts). Base316 is checked where it signs in.
			if (account?.provider === "google" || account?.provider === "github" || account?.provider === "sso") {
				const { providerVerifiedEmail } = await import("@/lib/federated-email");
				const verified = await providerVerifiedEmail(
					account.provider,
					user.email,
					(profile || {}) as Record<string, unknown>,
					account.access_token
				);
				if (!verified) {
					await recordAuthEvent("auth.sign-in", undefined, user.email, "failed", undefined, `${account.provider}_email_unverified`);
					return "/login?error=EmailNotVerified";
				}
			}

			// Their provider says who they are. Whether they belong in this
			// organisation is not its decision, and is answered here — before
			// the user row is written, so a refusal leaves nothing behind.
			if (account?.provider === "sso") {
				try {
					const { decideAdmission } = await import("@/lib/sso/provision");
					const admission = await decideAdmission(user.email);
					if (!admission.admitted) {
						await recordAuthEvent(
							"auth.sign-in",
							undefined,
							user.email,
							"failed",
							undefined,
							admission.reason,
							// They have no membership to look one up from, so
							// the organisation that refused them is carried
							// here — otherwise its admins never see the attempt.
							admission.organisationId
						);
						// NextAuth turns a returned path into ?error= on the
						// sign-in page.
						return `/login?error=${
							admission.reason === "invitation_only" ? "NotInvited" : "NoOrganisation"
						}`;
					}
				} catch (error) {
					console.error("Admitting a person from the identity provider failed:", error);
					// Refusing is the safe answer. A session created here would
					// hold no membership and no role, and could read nothing.
					return "/login?error=SignInFailed";
				}
			}

			// SHIELD: SAML — an organisation that enforces SSO admits its members
			// only through its identity provider; its break-glass account is the
			// exception (lib/sso/enforcement.ts). Passwords are refused in the
			// provider itself, below.
			if (account?.provider === "google" || account?.provider === "github" || account?.provider === "base316") {
				const { ssoRequiredForEmail } = await import("@/lib/sso/enforcement");
				const enforced = await ssoRequiredForEmail(user.email).catch(() => null);
				if (enforced) {
					await recordAuthEvent("auth.sign-in", undefined, user.email, "failed", undefined, `${account.provider}_sso_required`, enforced.organisationId);
					return "/login?error=SsoRequired";
				}
			}

			// SHIELD: Google and GitHub create an account on first sign-in through
			// the adapter, which would sidestep invitation-only registration.
			// Somebody new is admitted only with an invitation.
			if (account?.provider === "google" || account?.provider === "github") {
				const { mayCreateFederatedAccount, REGISTRATION_CLOSED } = await import(
					"@/lib/registration"
				);
				const [, known] = await asaw(getUserByEmail({ email: user.email }));
				if (!known && !(await mayCreateFederatedAccount(user.email))) {
					await recordAuthEvent(
						"auth.sign-in",
						undefined,
						user.email,
						"failed",
						undefined,
						"registration_closed"
					);
					return `/login?error=${REGISTRATION_CLOSED}`;
				}
			}

			// For federated providers, handle account linking
			if (
				account?.provider === "google" ||
				account?.provider === "github" ||
				account?.provider === "base316" ||
				account?.provider === "sso"
			) {
				const [, existingUser] = await asaw(
					getUserByEmail({ email: user.email })
				);

				// SHIELD: demo — no provider account is ever linked to the shared demo user or a demo colleague account.
				if (existingUser && isDemoAccountId(existingUser.id)) {
					await recordSignIn(undefined, undefined, "failed", undefined, `${account.provider}_demo_user`);
					return false;
				}

				// If user exists but doesn't have Google account linked
				if (existingUser) {
					try {
						// Check if Provider's account is already linked
						const existingAccount = await prisma.account.findFirst({
							where: {
								userId: existingUser.id,
								provider: account?.provider
							}
						});

						// If Provider's account not linked, link it manually
						if (!existingAccount) {
							await prisma.account.create({
								data: {
									userId: existingUser.id,
									type: account.type,
									provider: account.provider,
									providerAccountId: account.providerAccountId,
									access_token: account.access_token,
									expires_at: account.expires_at,
									id_token: account.id_token,
									refresh_token: account.refresh_token,
									scope: account.scope,
									token_type: account.token_type,
								}
							});
						}

						// Update user info if name/image is missing
						if (!existingUser.name || !existingUser.image) {
							const updateData: { name?: string; image?: string } = {};
							
							// Handle different profile structures for different providers
							if (account.provider === "google") {
								updateData.name = profile?.name || existingUser.name;
								// @ts-ignore - this is a bug in the types, `picture` is a valid on the `Profile` type
								updateData.image = profile?.picture || existingUser.image;
							} else if (account.provider === "github") {
								// @ts-ignore - this is a bug in the types, `login` is a valid on the `Profile` type
								updateData.name = profile?.name || profile?.login || existingUser.name;
								// @ts-ignore - this is a bug in the types, `avatar_url` is a valid on the `Profile` type
								updateData.image = profile?.avatar_url || existingUser.image;
							} else if (account.provider === "base316" || account.provider === "sso") {
								// Standard OIDC claims, so no provider-specific shapes here.
								updateData.name = profile?.name || existingUser.name;
								// @ts-ignore - `picture` is a standard OIDC claim the type omits
								updateData.image = profile?.picture || existingUser.image;
							}

							if (Object.keys(updateData).length > 0) {
								await asaw(
									updateUser({
										where: { email: user.email },
										data: updateData
									})
								);
							}
						}

					// Set the user ID to the existing user
					user.id = existingUser.id;
				} catch (error) {
					// Use separate parameters to prevent log injection
					console.error('Error linking account for provider:', account.provider, error);
					return false;
				}
				}
				return true;
			}

			return true;
		},
		async session({ session, token }: { session: any; token: any }) {
			try {
				session.user.id = token.id;

				// Only the token itself reaches the browser, and only for the
				// person it belongs to. It expires when the Base316 session does.
				if (token.base316Token) {
					session.base316Token = token.base316Token;
					session.base316UserId = token.base316UserId;
				}
			} catch (e) {
				console.log(e);
			}
			return session;
		},
	},
	events: {
		async signIn({ user, account }) {
			if (account?.provider === "register") return;
			// SHIELD: security — the signIn callback refused these providers
			// unless they verified the address, so the account's email is now
			// proven (lib/access/platform-admin.ts reads this).
			if (user.id && (account?.provider === "google" || account?.provider === "github" || account?.provider === "sso")) {
				await prisma.user
					.updateMany({ where: { id: user.id, emailVerified: null }, data: { emailVerified: new Date() } })
					.catch(() => undefined);
			}
			await recordSignIn(user.email || undefined, user.id, "success", undefined, account?.provider);
		},
		async signOut({ token }) {
			const id = (token as { id?: string } | null)?.id;
			if (id) await recordAuthEvent("auth.sign-out", id, undefined, "success");
		},
		async createUser({ user }) {
			// Run custom setup for new users
			if (user.email && user.id) {
				try {
					// Normalize email for consistency
					const normalizedEmail = user.email.toLowerCase().trim();
					
					const { moveSharedDBConfigToDBUser } = await import("@/lib/db-config");
					await moveSharedDBConfigToDBUser(normalizedEmail, user.id);

					const { moveInvitationsToMembership } = await import("@/lib/organisation");
					await moveInvitationsToMembership(normalizedEmail, user.id);
				} catch (error) {
					console.error("Error during new user setup:", error);
				}
			}
		}
	},
	providers: [
		// SHIELD: demo — "Try the demo" signs a visitor in as the one shared,
		// read-only demo user. It takes no input, so nothing a visitor sends
		// can choose another user; see lib/demo/sign-in.ts. Absent unless the
		// cloud edition names a demo organisation and user.
		...(demoEnabled()
			? [
				CredentialsProvider({
					id: DEMO_PROVIDER_ID,
					name: "Shield360 demo",
					// SHIELD: gated demo — the demo pass, required when the demo is gated.
					// It names no user: who the visitor becomes is still fixed.
					credentials: { pass: { label: "Pass", type: "text" } },
					// The request is read only for the caller's address (the per-address limit).
					async authorize(credentials, req) {
						const { authorizeDemoVisitor } = await import("@/lib/demo/sign-in");
						return (await authorizeDemoVisitor(req as never, credentials?.pass)) as never;
					},
				}),
			]
			: []),
		// The cloud edition signs people in on Base316's own hosted pages and
		// gets them back holding a one-minute authorization code. This provider
		// redeems it — with the secret key, on the server — and is what turns a
		// Base316 session into a Shield360 one.
		//
		// Not an OAuth provider: nothing here is redirected. The browser has
		// already been to Base316 and back by the time this runs.
		...(usesBase316()
			? [
				CredentialsProvider({
					id: "base316",
					name: "Base316",
					credentials: { code: { label: "Code", type: "text" } },
					async authorize(credentials, req) {
						const code = credentials?.code;
						if (!code) return null;

						try {
							const { exchangeAuthCode, resolveSession } = await import(
								"@/lib/base316/server"
							);
							const session = await exchangeAuthCode(code);
							const profile = await resolveSession(session.token);

							if (!profile.email) {
								await recordSignIn(undefined, undefined, "failed", req, "base316_no_email");
								return null;
							}

							// Base316 owns who exists; Shield360 keeps a row so its
							// own tables have something to point at. Matched on
							// email, which is unique per Base316 environment.
							const [, existing] = await asaw(
								getUserByEmail({ email: profile.email })
							);
							// SHIELD: demo — the shared demo user and the demo's colleague accounts are never anybody's own account.
							if (existing && isDemoAccountId(existing.id)) {
								await recordSignIn(undefined, undefined, "failed", req, "base316_demo_user");
								return null;
							}
							// SHIELD: security — an existing account is matched on
							// email, so only a Base316 session that has verified
							// that address may sign in as it.
							if (existing && !profile.emailVerified) {
								await recordSignIn(profile.email, undefined, "failed", req, "base316_email_unverified");
								return null;
							}

							const user =
								existing ||
								(await createFederatedUser({
									email: profile.email,
									name: profile.name,
									image: profile.image,
								}));
							if (profile.emailVerified) {
								await prisma.user
									.updateMany({ where: { id: user.id, emailVerified: null }, data: { emailVerified: new Date() } })
									.catch(() => undefined);
							}

							return {
								id: user.id,
								email: profile.email,
								name: profile.name || user.name,
								image: profile.image,
								base316Token: session.token,
								base316UserId: profile.id,
							} as never;
						} catch (error) {
							console.error("Base316 code exchange failed:", error);
							await recordSignIn(undefined, undefined, "failed", req, "base316_exchange_failed");
							return null;
						}
					},
				}),
			]
			: []),
		// SHIELD: SAML — an organisation's own identity provider. The ACS route
		// (api/auth/saml/[organisationId]/acs) checks the signed response and
		// hands the sign-in page a one-minute, single-use code; this redeems it.
		// The code is the only input, and it names the user server-side.
		CredentialsProvider({
			id: "saml",
			name: "SAML single sign-on",
			credentials: { code: { label: "Code", type: "text" } },
			async authorize(credentials, req) {
				const { redeemLoginCode } = await import("@/lib/sso/saml/service");
				const redeemed = await redeemLoginCode(credentials?.code);
				if (!redeemed) {
					await recordSignIn(undefined, undefined, "failed", req, "saml_code_invalid");
					return null;
				}
				const [, user] = await asaw(getUserById({ id: redeemed.userId }));
				if (!user || isDemoAccountId(user.id)) return null;
				return { id: user.id, email: user.email, name: user.name, image: user.image } as never;
			},
		}),
		// An enterprise deployment points at the customer's own OIDC issuer —
		// Entra, Okta, or anything else that publishes a discovery document.
		// Unconfigured it simply does not appear.
		...(ssoConfigured()
			? [
				{
					id: "sso",
					name: "Single sign-on",
					type: "oauth" as const,
					wellKnown: `${ssoIssuer()}/.well-known/openid-configuration`,
					clientId: ssoClientId(),
					clientSecret: ssoClientSecret(),
					// `groups` is asked for only when a role mapping exists to
					// read it with; some providers reject an unknown scope.
					authorization: { params: { scope: ssoScopes() } },
					idToken: true,
					// The authorization code is public once it reaches the
					// browser; PKCE is what stops a stolen one being redeemed.
					// The issuer advertises S256.
					checks: ["pkce", "state"] as ("pkce" | "state")[],
					profile(profile: Record<string, unknown>) {
						return {
							id: String(profile.sub),
							name:
								(profile.name as string) ||
								(profile.preferred_username as string) ||
								(profile.email as string),
							email: profile.email as string,
							image: (profile.picture as string) ?? null,
						};
					},
				},
			]
			: []),
		...(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET
			? [
				GoogleProvider({
					clientId: process.env.GOOGLE_CLIENT_ID,
					clientSecret: process.env.GOOGLE_CLIENT_SECRET,
				}),
			]
			: []),
		...(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET
			? [
				GithubProvider({
					clientId: process.env.GITHUB_CLIENT_ID,
					clientSecret: process.env.GITHUB_CLIENT_SECRET,
				}),
			]
			: []),
		// Email and password, for the deployments that own their own users.
		// A deployment that has connected a provider has none: that provider is
		// the way in, and a form here would be a second front door past it —
		// for cloud past Base316, for an enterprise past their own Okta, where
		// it would also undo the joining rules by letting anybody register
		// themselves rather than be admitted.
		//
		// The lever if a provider is ever unreachable is the configuration that
		// selects it: unset the SSO settings, or flip `SHIELD360_EDITION` off
		// cloud, and restart.
		...(usesBase316() || ssoConfigured()
			? []
			: [
			CredentialsProvider({
				id: "login",
				name: "Credentials Login",
				credentials: {
					email: {
						label: "Email",
						type: "email",
						placeholder: "shield360@shield360.ai",
					},
					password: { label: "Password", type: "password" },
				},
				async authorize(credentials, req) {
					if (!credentials) return null;
					// SHIELD: security — a ceiling on password guessing, per address and per account.
					const { credentialSignInLimited } = await import("@/lib/ratelimit/credential-sign-in");
					if (await credentialSignInLimited(credentials.email, req as never)) {
						await recordSignIn(credentials.email, undefined, "failed", req, "rate_limited");
						return null;
					}
					const [err, user] = await asaw(
						getUserByEmail({ email: credentials.email, selectPassword: true })
					);
					if (!user || err) {
						await recordSignIn(credentials.email, undefined, "failed", req, "no_such_user");
						return err || "No such user exists!";
					}
					// SHIELD: demo — a demo account has no password, and is refused even if one were set.
					if (isDemoAccountId(user.id)) {
						await recordSignIn(credentials.email, undefined, "failed", req, "demo_account");
						return null;
					}
					const passwordsMatch = await doesPasswordMatches(
						credentials.password,
						user.password
					);

					// SHIELD: SAML — members of an organisation that enforces SSO
					// sign in through it, not with a password (break-glass excepted).
					if (passwordsMatch) {
						const { ssoRequiredFor } = await import("@/lib/sso/enforcement");
						const enforced = await ssoRequiredFor(user.id);
						if (enforced) {
							await recordSignIn(credentials.email, user.id, "failed", req, "password_sso_required");
							throw new Error("SsoRequired");
						}
						return user;
					}
					await recordSignIn(credentials.email, user.id, "failed", req, "wrong_password");
					return null;
				},
			}),
			CredentialsProvider({
				id: "register",
				name: "Credentials Register",
				credentials: {
					email: {
						label: "Email",
						type: "email",
						placeholder: "shield360@shield360.ai",
					},
					password: { label: "Password", type: "password" },
				},
				async authorize(credentials) {
					if (!credentials?.email || !credentials?.password) return null;
					const [err, user] = await asaw(
						createNewUser({
							email: credentials?.email,
							password: credentials?.password,
						})
					);

					// SHIELD: asaw hands back `error.toString()`; drop its "Error: "
					// prefix so the form can match codes such as RegistrationClosed.
					if (err) throw new Error(String(err).replace(/^Error: /, ""));
					return user;
				},
			}),
			]),
	],
	pages: {
		signIn: "/login",
		newUser: "/register",
		error: "/login", // Redirect errors back to login page
	},
	// NextAuth would otherwise keep a session alive for 30 days. Roles are
	// re-applied and access is re-checked at sign-in, so that is also how long
	// somebody removed at the identity provider would keep theirs. A day is
	// short enough to matter and long enough not to be felt.
	session: { strategy: "jwt" as const, maxAge: 24 * 60 * 60 },
} as AuthOptions;

const handler = NextAuth(authOptions);

export { handler as GET, handler as POST };