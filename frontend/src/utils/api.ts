const configuredApiUrl = import.meta.env.VITE_API_URL?.trim();
const isProduction = import.meta.env.PROD;
// Cloudflare Pages and the API Worker are separate deployments. Keep the
// production Worker as the safe fallback while allowing build-time override.
const productionWorkerApiUrl = 'https://tqi-erp-api.naren092104.workers.dev/api';
export const API_BASE_URL = (configuredApiUrl || (isProduction ? productionWorkerApiUrl : '/api')).replace(/\/+$/, '');
const externalApiOrigin = /^https?:\/\//i.test(API_BASE_URL)
  ? new URL(API_BASE_URL).origin
  : '';

export function apiUrl(path: string): string {
  if (!path) return API_BASE_URL;
  if (path.startsWith('data:') || path.startsWith('blob:')) return path;
  if (path.startsWith('http://') || path.startsWith('https://')) {
    if (!isProduction || externalApiOrigin) return path;
    try {
      const url = new URL(path);
      return `${url.pathname}${url.search}${url.hash}`;
    } catch {
      return path;
    }
  }

  let cleanPath = path.startsWith('/') ? path : `/${path}`;
  if (cleanPath.startsWith('/api/') && typeof window !== 'undefined') {
    try {
      const selectedAcademicYearId = window.localStorage.getItem('tqi_selected_academic_year_id');
      if (selectedAcademicYearId && !/[?&]academicYearId=/.test(cleanPath)) {
        const separator = cleanPath.includes('?') ? '&' : '?';
        cleanPath = `${cleanPath}${separator}academicYearId=${encodeURIComponent(selectedAcademicYearId)}`;
      }
    } catch {
      // Continue without year context if browser storage is unavailable.
    }
  }
  if (cleanPath.startsWith('/api/')) {
    return `${API_BASE_URL}${cleanPath.slice(4)}`;
  }
  if (cleanPath === '/api') {
    return API_BASE_URL;
  }
  if (cleanPath.startsWith('/storage/')) {
    return externalApiOrigin ? `${externalApiOrigin}${cleanPath}` : cleanPath;
  }
  return `${API_BASE_URL}${cleanPath}`;
}
