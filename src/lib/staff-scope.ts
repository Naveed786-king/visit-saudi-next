// Staff opened from the security console: signed in as limited staff (role EDITOR, address …@console.staff),
// never as the owner. They see only the dashboard, applications, enquiries, customers, referral partners,
// blog, prices and their own account. Edge-safe (used by the middleware, the admin menu and the routes).
export const STAFF_MAIL_DOMAIN = 'console.staff';
export const isConsoleStaff = (email?: string | null) => !!email && email.toLowerCase().endsWith('@' + STAFF_MAIL_DOMAIN);

/** the admin pages console staff can open (anything else goes back to the dashboard) */
export const STAFF_PAGES = ['/admin', '/admin/applications', '/admin/leads', '/admin/customers', '/admin/site-posts', '/admin/prices', '/admin/profile'];
export const staffPageOk = (path: string) => path === '/admin/login' || STAFF_PAGES.some((p) => path === p || path === p + '/' || (p !== '/admin' && path.startsWith(p + '/')));

/** admin APIs console staff can never call, whatever their role would allow */
const STAFF_API_DENY = /^\/api\/admin\/(settings|backup|export|site-stats|visual|vs-file|chatbot|autopublisher|translations|client-system|notifications|test-email|whatsapp|payments|steps|documents)(\/|$)/;
/** pictures: staff can pick and upload them for blog posts, never delete them */
export const staffApiOk = (pathname: string, method = 'GET') => !STAFF_API_DENY.test(pathname) && !(method === 'DELETE' && /^\/api\/admin\/media(\/|$)/.test(pathname));

/** posts (blog) and prices actions console staff may use in the content routes */
export const STAFF_POST_ACTIONS = new Set(['posts', 'post', 'post-delete', 'post-visibility', 'guide-reset', 'translate']);
