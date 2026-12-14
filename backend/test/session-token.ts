import { PrismaService } from '../src/services/prisma.service';
import { SessionService } from '../src/services/session.service';

type ModuleRef = { get<T>(type: new (...args: never[]) => T): T };

/**
 * Access token of a real session (typ "access", bound to a refresh token
 * family). Needed for ADMIN and DOCTOR, whose legacy typ-less tokens the
 * guard refuses. Synthetic users only.
 */
export async function sessionTokenFor(moduleRef: ModuleRef, userId: string): Promise<string> {
  const user = await moduleRef.get(PrismaService).user.findUniqueOrThrow({
    where: { id: userId },
    select: { id: true, email: true, role: true, tokenVersion: true },
  });
  const session = await moduleRef.get(SessionService).createSession(user);
  return session.accessToken;
}
