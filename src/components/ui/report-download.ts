import { trackEvent, type AnalyticsPageId } from '@/lib/analytics/client';

/** 只确认浏览器触发了下载。文件名可能含地址，不能作为统计属性。 */
export function triggerReportDownload(blob: Blob, filename: string, event: {
  format: 'png_download' | 'markdown_download';
  page: AnalyticsPageId;
  mode: 'lookup' | 'self';
  mask_ip: boolean;
}) {
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  try {
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    const { page, mode, format, mask_ip } = event;
    trackEvent('share_export', { page, mode, format, mask_ip });
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }
}
