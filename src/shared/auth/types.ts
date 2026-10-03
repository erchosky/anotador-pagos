export type Role = 'OWNER' | 'CLIENT';

export interface Session {
  userId: string;
  /** The handle they sign in with. Null only for an account created before handles existed. */
  username: string | null;
  displayName: string;
  role: Role;
  workspaceId: string;
  timezone: string;
  /** Unread notifications at the moment the session was resolved, for the shell badge. */
  unreadCount: number;
  /** Operational state of the whole installation (0048). Writes are refused unless NORMAL. */
  mode: OperationalMode;
}

export type OperationalMode = 'NORMAL' | 'READ_ONLY' | 'MAINTENANCE';

export interface Credentials {
  email: string;
  password: string;
}

export interface AuthProvider {
  readonly name: 'supabase' | 'local';
  /** Returns the authenticated user id, or null when there is no session. */
  currentUserId(): Promise<string | null>;
  signIn(credentials: Credentials): Promise<{ userId: string }>;
  signOut(): Promise<void>;
  /** Creates the auth user behind an accepted invitation. */
  createUser(credentials: Credentials): Promise<{ userId: string }>;
  /** Removes an auth user that never became a member (compensation, never a feature). */
  deleteUser(userId: string): Promise<void>;
  changePassword(userId: string, currentPassword: string, newPassword: string): Promise<void>;
}
