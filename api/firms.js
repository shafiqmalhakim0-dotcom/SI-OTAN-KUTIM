export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const key = String(process.env.FIRMS_MAP_KEY || "").trim().replace(/^["']|["']$/g, "").trim();
  if (!key) return res.status(503).json({ error: "Konfigurasi NASA FIRMS belum tersedia di server." });

  // Suomi-NPP stopped delivering new observations on 2 Nov 2026.
  // NOAA-20 and NOAA-21 are the operational VIIRS replacements.
  const sources = ["VIIRS_NOAA20_NRT", "VIIRS_NOAA21_NRT"];
  const area = "115.8,-0.1,119.0,1.9";
  const days = 2;

  const fetchSource = async (source) => {
    const url = "https://firms.modaps.eosdis.nasa.gov/api/area/csv/" +
      encodeURIComponent(key) + "/" + source + "/" + area + "/" + days;
    const response = await fetch(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(20000),
      headers: { Accept: "text/csv" }
    });
    if (!response.ok) throw new Error(source + " HTTP " + response.status);

    const csv = await response.text();
    const lines = csv.replace(/^\uFEFF/, "").split(/\r?\n/).filter((line) => line.trim());
    const header = (lines[0] || "").toLowerCase();
    if (!header.includes("latitude") || !header.includes("longitude")) {
      throw new Error(source + " returned invalid CSV header");
    }
    return { source, header: lines[0], rows: lines.slice(1) };
  };

  const results = await Promise.allSettled(sources.map(fetchSource));
  const successful = results
    .filter((result) => result.status === "fulfilled")
    .map((result) => result.value);
  const failed = results
    .map((result, index) => result.status === "rejected" ? sources[index] : null)
    .filter(Boolean);

  if (!successful.length) {
    console.error("[NASA FIRMS] All VIIRS feeds failed:", results.map((r) =>
      r.status === "rejected" ? r.reason?.message : "OK"
    ));
    return res.status(502).json({ error: "Semua feed VIIRS NOAA dari NASA FIRMS gagal diakses." });
  }

  const canonicalHeader = successful[0].header;
  const compatible = successful.filter((feed) =>
    feed.header.toLowerCase() === canonicalHeader.toLowerCase()
  );
  const incompatible = successful.filter((feed) => !compatible.includes(feed));
  const rows = compatible.flatMap((feed) => feed.rows);
  const partialSources = [...failed, ...incompatible.map((feed) => feed.source)];

  if (!compatible.length) {
    return res.status(502).json({ error: "Format CSV antar-feed NASA FIRMS tidak kompatibel." });
  }

  const fetchedAt = new Date().toISOString();
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("X-FIRMS-Source", compatible.map((feed) => feed.source).join(","));
  res.setHeader("X-FIRMS-Partial-Sources", partialSources.join(","));
  res.setHeader("X-FIRMS-Fetched-At", fetchedAt);
  res.setHeader("X-FIRMS-Data-Window-Days", String(days));
  res.setHeader("Cache-Control", "s-maxage=300, stale-while-revalidate=120");
  res.setHeader("X-Content-Type-Options", "nosniff");
  return res.status(200).send([canonicalHeader, ...rows].join("\n") + "\n");
}
