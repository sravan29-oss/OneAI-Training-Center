const site = 'https://one-ai-training-center.vercel.app';
const catalog = 'https://oneai-training-center.onrender.com/api/courses';
const slugFormat = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export default async function sitemap(request, response) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.setHeader('Allow', 'GET, HEAD');
    response.status(405).end();
    return;
  }

  try {
    const result = await fetch(catalog, { signal: AbortSignal.timeout(50_000) });
    if (!result.ok) throw new Error('Public catalog unavailable');
    const courses = await result.json();
    if (!Array.isArray(courses)) throw new Error('Invalid public catalog response');

    const paths = new Set(['/', '/curriculum']);
    for (const course of courses) {
      if (course?.published === true && course.publicVisible === true && course.status === 'PUBLISHED'
        && typeof course.slug === 'string' && course.slug.length <= 100 && slugFormat.test(course.slug)) {
        paths.add('/courses/' + course.slug);
      }
    }
    const urls = [...paths].map(path => '  <url><loc>' + site + path + '</loc></url>').join('\n');
    const xml = '<?xml version="1.0" encoding="UTF-8"?>\n'
      + '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + urls + '\n</urlset>\n';
    response.setHeader('Content-Type', 'application/xml; charset=utf-8');
    response.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=60');
    response.status(200).end(request.method === 'HEAD' ? undefined : xml);
  } catch {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Retry-After', '60');
    response.status(503).end('Sitemap temporarily unavailable');
  }
}
