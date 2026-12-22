import { useCallback, useEffect, useState } from 'react';

/**
 * Routing, in about forty lines.
 *
 * The server answers every unknown path with index.html, so real paths work and there is no need
 * for a hash. React Router would do this and a great deal more; four tabs and one dynamic route do
 * not justify the dependency, and the whole surface is visible here.
 */

export type Route =
  | { name: 'chat' }
  | { name: 'browse' }
  | { name: 'menu'; restaurantId: string }
  | { name: 'orders' }
  | { name: 'you' }
  | { name: 'join'; code: string };

export function parseRoute(pathname: string): Route {
  const join = pathname.match(/^\/join\/([a-f0-9]{32})$/);
  if (join) return { name: 'join', code: join[1] };

  const menu = pathname.match(/^\/r\/([A-Za-z0-9_-]{1,24})$/);
  if (menu) return { name: 'menu', restaurantId: menu[1] };

  if (pathname.startsWith('/browse')) return { name: 'browse' };
  if (pathname.startsWith('/orders')) return { name: 'orders' };
  if (pathname.startsWith('/you')) return { name: 'you' };
  return { name: 'chat' };
}

export function hrefFor(route: Route): string {
  switch (route.name) {
    case 'browse':
      return '/browse';
    case 'menu':
      return `/r/${route.restaurantId}`;
    case 'orders':
      return '/orders';
    case 'you':
      return '/you';
    case 'join':
      return `/join/${route.code}`;
    default:
      return '/';
  }
}

export function useRoute(): [Route, (to: Route, replace?: boolean) => void] {
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.pathname));

  // The back button has to work, so popstate is the source of truth rather than our own state.
  useEffect(() => {
    const onPop = () => setRoute(parseRoute(window.location.pathname));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const go = useCallback((to: Route, replace = false) => {
    const href = hrefFor(to);
    if (replace) window.history.replaceState({}, '', href);
    else window.history.pushState({}, '', href);
    setRoute(to);
    window.scrollTo({ top: 0 });
  }, []);

  return [route, go];
}

/**
 * A link that routes in place.
 *
 * It stays a real `<a href>` so it can be opened in a new tab, copied, and read as a link by a
 * screen reader; only an ordinary left-click is intercepted.
 */
export function navHandler(go: (to: Route) => void, to: Route) {
  return (e: React.MouseEvent) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    go(to);
  };
}
