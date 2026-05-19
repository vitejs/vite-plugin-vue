// SECRET_IN_ROOT
// This file lives inside the Vite root but outside server.fs.allow.
// It must never be served via the ?vue&src=true code path.
export const inRootSecret = 'SECRET_IN_ROOT'
