export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const key = String(process.env.FIRMS_MAP_KEY || "").trim().replace(/^["']|["']$/g, "").trim();
  if (!key) return res.status(503).json({ error: "Konfigurasi NASA FIRMS belum tersedia di server." });

  const source = "VIIRS_SNPP_NRT";
  const area = "115.8,-0.1,119.0,1.9";
  const days = 2;
  const url = "https://firms.modaps.eosdis.nasa.gov/api/area/csv/" +
    encodeURIComponent(key) + "/" + source + "/" + area + "/" + days;

  try {
    const response = await fetch(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(20000),
      headers: { Accept: "text/csv" }
    });
    if (!response.ok) {
      console.error("[NASA FIRMS] Upstream HTTP", response.status);
      return res.status(502).json({ error: "NASA FIRMS tidak menerima permintaan.", upstreamStatus: response.status });
    }

    const csv = await response.text();
    const header = (csv.split(/\r?\n/, 1)[0] || "").replace(/^\uFEFF/, "").toLowerCase();
    if (!header.includes("latitude") || !header.includes("longitude")) {
      console.error("[NASA FIRMS] Upstream returned invalid CSV header");
      return res.status(502).json({ error: "Respons NASA FIRMS bukan CSV deteksi yang valid." });
    }

    const fetchedAt = new Date().toISOString();
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("X-FIRMS-Source", source);
    res.setHeader("X-FIRMS-Fetched-At", fetchedAt);
    res.setHeader("Cache-Control", "s-maxage=300, stale-while-revalidate=120");
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.status(200).send(csv);
  } catch (error) {
    console.error("[NASA FIRMS] Upstream request failed:", error?.name || "Error");
    return res.status(502).json({
      error: "Koneksi ke NASA FIRMS gagal.",
      reason: error?.name === "TimeoutError" ? "TIMEOUT" : "NETWORK_ERROR"
    });
  }
}
