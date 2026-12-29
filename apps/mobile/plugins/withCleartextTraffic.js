// 本地 Expo config plugin：为 Android 清单开启明文 HTTP（android:usesCleartextTraffic="true"）
//
// 背景：Expo 的 app.json 并不支持 `android.usesCleartextTraffic` 字段（写了也会被忽略，
// 生成出来的 AndroidManifest.xml 里没有该属性），而 Android 9+ 默认禁止 App 发起 http:// 请求。
// 因此当后端还是 http://（内网 IP / 临时测试）时，必须用 config plugin 真正写入清单。
//
// 说明：仅用于 http 测试环境；后端切到 https 后可移除 app.json plugins 里的本插件。
const { withAndroidManifest } = require("expo/config-plugins");

module.exports = function withCleartextTraffic(config) {
  return withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults;
    const application = manifest.manifest.application && manifest.manifest.application[0];
    if (application) {
      application.$["android:usesCleartextTraffic"] = "true";
    }
    return cfg;
  });
};
