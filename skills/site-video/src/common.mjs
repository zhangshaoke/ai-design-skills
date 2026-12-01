import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 成片画布（横屏 16:9，和历史视频一致）
export const CANVAS = { w: 1920, h: 1080 };

// 网站按较窄的 CSS 宽度渲染再放大到整个画布，手机上字才看得清
export function viewportFor(cssWidth = 1120) {
  const scale = CANVAS.w / cssWidth;
  return { width: cssWidth, height: Math.round(CANVAS.h / scale), scale };
}

export const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// 抖音审核限制：成片里不能出现网址、"下载"、微信等第三方平台信息
export const BANNED = {
  // 旁白、标题、话题里不能出现的词
  copy: /下载|网址|链接|微信|公众号|QQ|B站|哔哩|小红书|微博|淘宝|支付宝|快手|二维码|加群|私信|https?:|www\.|\.(com|cn|net|org|io)\b/i,
  // 网页上含这些字的元素，录屏时会被隐藏
  page: '下载|链接|网址|电话|手机号|联系方式|客服|微信|公众号|QQ|B站|哔哩|bilibili|小红书|微博|淘宝|支付宝|快手|二维码|粉丝群|加群|打赏|备案|ICP备|https?://|www\\.|[a-z0-9-]+\\.(com|cn|net|org|io)\\b',
  // 图片地址或说明含这些字的图片，录屏时会被隐藏
  image: 'wechat|weixin|wx|qq|qrcode|qr-code|bilibili|weibo|alipay|douyin',
};
