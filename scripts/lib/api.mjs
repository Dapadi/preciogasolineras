// Descarga y normalización de los datos de la API de precios de
// carburantes del Ministerio.

import { API_URL, API_FALLBACK_URLS, FUELS } from "../config.mjs";
import { brandFromName, colorFromName, initialsFromName } from "./format.mjs";

function parsePrice(v) {
  if (!v) return null;
  const n = parseFloat(String(v).replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

function parseCoord(v) {
  if (!v) return null;
  const n = parseFloat(String(v).replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

// Error específico de "el Ministerio no responde": el build lo distingue de un
// fallo propio (bug, plantilla rota) para no marcar como roto el workflow
// cuando lo único que pasa es que la API está caída.
export class ApiUnavailableError extends Error {}

const ATTEMPTS_PER_HOST = 3;
const TIMEOUT_MS = 30_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchJson(url) {
  const res = await fetch(url, {
    headers: { Accept: "application/json", "User-Agent": "preciogasolineras-build" },
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });
  if (!res.ok) throw new Error(`estado ${res.status}`);
  const json = await res.json();
  if (!json || !Array.isArray(json.ListaEESSPrecio)) throw new Error("respuesta sin ListaEESSPrecio");
  return json;
}

// Prueba cada host (el principal primero) con reintentos y espera creciente.
// Si todos fallan lanza ApiUnavailableError con el detalle de cada intento.
async function fetchProvincia(codigo) {
  const errors = [];
  for (const base of [API_URL, ...API_FALLBACK_URLS]) {
    const host = new URL(base).host;
    for (let attempt = 1; attempt <= ATTEMPTS_PER_HOST; attempt++) {
      try {
        return await fetchJson(base + codigo);
      } catch (err) {
        errors.push(`${host} intento ${attempt}: ${err.message}`);
        if (attempt < ATTEMPTS_PER_HOST) await sleep(attempt * 5_000);
      }
    }
  }
  throw new ApiUnavailableError(
    `La API del Ministerio no responde para la provincia ${codigo}:\n  ${errors.join("\n  ")}`
  );
}

// Descarga las provincias indicadas y devuelve { updatedAt, stations }.
// stations no lleva todavía slugs (eso lo añade lib/group.mjs), solo los
// campos "en bruto" ya normalizados a números y texto.
export async function fetchStations(provincias) {
  let updatedAt = new Date().toISOString();
  const stations = [];

  for (const codigo of provincias) {
    const json = await fetchProvincia(codigo);
    if (json["Fecha"]) updatedAt = json["Fecha"];
    const all = json.ListaEESSPrecio || [];

    for (const e of all) {
      const name = e["Rótulo"] || "Gasolinera";

      // Precio de cada carburante del catálogo (null si esta gasolinera no
      // lo vende). Si no vende ninguno de los que seguimos, se descarta.
      const prices = {};
      let sellsSomething = false;
      for (const fuel of FUELS) {
        const price = parsePrice(e[fuel.apiField]);
        prices[fuel.id] = price;
        if (price !== null) sellsSomething = true;
      }
      if (!sellsSomething) continue;

      const municipio = (e["Municipio"] || "").trim();
      // Algunas provincias vienen como "VALENCIA/VALÈNCIA": nos quedamos
      // con el primer nombre para el slug y el nombre mostrado.
      const provincia = (e["Provincia"] || "").trim().split("/")[0].trim();

      stations.push({
        // Identificador estable del Ministerio: se usa como clave del
        // histórico de precios porque, a diferencia del nombre, no cambia
        // si la gasolinera se renombra.
        ideess: (e["IDEESS"] || "").trim(),
        name,
        addr: (e["Dirección"] || "").trim(),
        cp: (e["C.P."] || "").trim(),
        municipio,
        provincia,
        prices,
        brand: brandFromName(name),
        lat: parseCoord(e["Latitud"]),
        lng: parseCoord(e["Longitud (WGS84)"]),
        color: colorFromName(name),
        initials: initialsFromName(name)
      });
    }
  }

  return { updatedAt, stations };
}
