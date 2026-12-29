module.exports = function (api) {
  api.cache(true);
  return {
    presets: ["babel-preset-expo"],
    // 如接入 reanimated 动画，可在此追加 plugins: ["react-native-reanimated/plugin"]
  };
};
