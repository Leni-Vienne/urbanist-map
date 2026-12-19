import { createRouter, createWebHistory, type RouteRecordRaw } from "vue-router";
import { useAuthStore } from "@/stores/authStore";

// Lazy so the map runtime is not part of the entry chunk shared by /legal, /contact and admin.
const Home = () => import("@/pages/Home.vue");

const routes: RouteRecordRaw[] = [
  {
    path: "/",
    name: "Home",
    component: Home,
  },
  {
    path: "/projects",
    name: "Projects",
    component: Home,
  },
  {
    path: "/places/:place?",
    name: "Places",
    component: Home,
  },
  {
    // SEO deep link. Renders the full SPA (same Home view); the deep-link handler in Home reads the
    // slug, fetches the project and focuses the map on it. Server-rendered meta for bots is injected
    // by the Cloudflare Pages Function, not here.
    path: "/project/:slug",
    name: "ProjectBySlug",
    component: Home,
  },
  {
    path: "/edit-osm/:id?",
    redirect(to) {
      return {
        name: "Home",
        query: { "osm-edit": to.params.id ?? null, error: to.query.error },
        hash: to.hash,
      };
    },
  },
  {
    path: "/legal",
    name: "Legal",
    component: () => import("@/pages/Legal.vue"),
  },
  {
    path: "/contact",
    name: "Contact",
    component: () => import("@/pages/Contact.vue"),
  },
  {
    path: "/admin/reports",
    name: "AdminReports",
    component: () => import("@/pages/AdminReportsPage.vue"),
    meta: { requiresAuth: true, requiresAdmin: true },
  },
  {
    path: "/admin/user/:userId",
    name: "AdminUserContributions",
    component: () => import("@/pages/AdminUserContributionsPage.vue"),
    meta: { requiresAuth: true, requiresAdmin: true },
  },
  // Catch-all route, redirect unknown paths to home
  { path: "/:pathMatch(.*)*", redirect: "/" },
];

export const router = createRouter({
  history: createWebHistory(),
  routes,
});

// Router guard to check authentication and admin status
router.beforeEach(async (to) => {
  const authStore = useAuthStore();

  if (to.meta.requiresAuth) {
    // Block navigation for protected routes until auth is resolved
    await authStore.initialize();

    if (!authStore.isAuthenticated) return { name: "Home" };
    if (to.meta.requiresAdmin && !authStore.isAdmin) return { name: "Home" };
  } else {
    // Fire auth check in background without blocking navigation for public routes
    void authStore.initialize();
  }
  return true;
});
