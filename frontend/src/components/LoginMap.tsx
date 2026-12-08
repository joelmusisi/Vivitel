import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { useEffect, useRef, useState } from "react";
import { LOGIN_MAP_ROUTES } from "../data/loginMapRoutes";
import { measureRoute, pointAlong } from "../utils/routeMotion";

/** Seconds one vehicle takes to drive its road once. */
const DRIVE_SECONDS = [150, 175, 160];

const vehicleIcon = L.divIcon({
  className: "login-map__vehicle",
  iconSize: [30, 30],
  iconAnchor: [15, 15],
  html: '<svg width="30" height="30" viewBox="0 0 30 30"><circle cx="15" cy="15" r="13" fill="rgba(200,245,0,0.2)"/><path d="M15 5l7 18-7-4-7 4z" fill="#c8f500" stroke="#143b0a" stroke-width="1.4" stroke-linejoin="round"/></svg>'
});

/** Decorative sign-in background: a dark street map with vehicles on real roads. No customer data. */
export default function LoginMap() {
  const holder = useRef<HTMLDivElement | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!holder.current) return;
    const map = L.map(holder.current, {
      zoomControl: false, attributionControl: false, dragging: false, scrollWheelZoom: false, doubleClickZoom: false,
      boxZoom: false, keyboard: false, touchZoom: false, zoomAnimation: false, fadeAnimation: false
    });
    const fit = () => map.fitBounds(L.latLngBounds(LOGIN_MAP_ROUTES.flat()), { padding: [0, 0], animate: false });
    fit();
    // If the tiles cannot load, the normal background simply stays.
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png").once("tileload", () => setReady(true)).addTo(map);

    const routes = LOGIN_MAP_ROUTES.map((points) => measureRoute(points));
    for (const route of routes) L.polyline(route.points, { color: "#8fdc1a", weight: 4, opacity: 0.55, interactive: false }).addTo(map);
    const markers = routes.map((route) => L.marker(route.points[0], { icon: vehicleIcon, interactive: false, keyboard: false }).addTo(map));
    const place = (seconds: number) =>
      routes.forEach((route, i) => {
        const { point, heading } = pointAlong(route, (seconds / DRIVE_SECONDS[i] + 0.35 * i + 0.2) * route.length);
        markers[i].setLatLng(point);
        const svg = markers[i].getElement()?.querySelector("svg");
        if (svg) svg.style.transform = `rotate(${heading}deg)`;
      });
    place(0);

    let frame = 0;
    // The browser pauses this while the tab is hidden. People who ask for less motion get a still map.
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const started = performance.now();
      const step = (now: number) => {
        place((now - started) / 1000);
        frame = requestAnimationFrame(step);
      };
      frame = requestAnimationFrame(step);
    }
    map.on("resize", fit);
    return () => {
      cancelAnimationFrame(frame);
      map.remove();
    };
  }, []);

  return (
    <>
      <div ref={holder} className={`login-map${ready ? " is-ready" : ""}`} />
      {ready && <div className="login-map__shade" />}
      {ready && <span className="login-map__credit">© OpenStreetMap contributors</span>}
    </>
  );
}
