<script>
// This .vue file lives inside the Vite root but outside server.fs.allow.
// Its blocks must never be served via the ?vue&type=... descriptor path.
export const inRootDescriptorSecret = 'SECRET_IN_ROOT_DESCRIPTOR'
</script>
