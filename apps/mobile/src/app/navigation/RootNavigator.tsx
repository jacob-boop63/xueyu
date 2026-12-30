import React from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { NavigationContainer } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { colors } from "../../shared/theme.js";
import { useAuth } from "../../features/auth/state/AuthContext.js";
import { LoginScreen } from "../../features/auth/screens/LoginScreen.js";
import { RegisterScreen } from "../../features/auth/screens/RegisterScreen.js";
import { MistakesHomeScreen } from "../../features/mistakes/screens/MistakesHomeScreen.js";
import { CaptureScreen } from "../../features/mistakes/screens/CaptureScreen.js";
import { ScanCameraScreen } from "../../features/mistakes/screens/ScanCameraScreen.js";
import { ScanPreviewScreen } from "../../features/mistakes/screens/ScanPreviewScreen.js";
import { CropCorrectionScreen } from "../../features/mistakes/screens/CropCorrectionScreen.js";
import { MultiPageReviewScreen } from "../../features/mistakes/screens/MultiPageReviewScreen.js";
import { QuestionConfirmScreen } from "../../features/mistakes/screens/QuestionConfirmScreen.js";
import { CollectionsScreen } from "../../features/mistakes/screens/CollectionsScreen.js";
import { QuestionDetailScreen } from "../../features/mistakes/screens/QuestionDetailScreen.js";
import { DocumentEditorScreen } from "../../features/mistakes/screens/DocumentEditorScreen.js";
import { ExportScreen } from "../../features/mistakes/screens/ExportScreen.js";
import { MODULE_REGISTRY } from "./moduleRegistry.js";
import type { RootStackParamList } from "./types.js";

const Stack = createNativeStackNavigator<RootStackParamList>();

/**
 * 路由名 → 页面组件映射。
 * 新增学习模块时：在 moduleRegistry.ts 注册路由，并在这里补一行组件映射。
 */
const SCREEN_COMPONENTS: Record<string, React.ComponentType<any>> = {
  Home: MistakesHomeScreen,
  MistakesCapture: CaptureScreen,
  MistakesScanCamera: ScanCameraScreen,
  MistakesScanPreview: ScanPreviewScreen,
  MistakesCropCorrection: CropCorrectionScreen,
  MistakesMultiPage: MultiPageReviewScreen,
  MistakesConfirm: QuestionConfirmScreen,
  MistakesCollections: CollectionsScreen,
  MistakesQuestionDetail: QuestionDetailScreen,
  MistakesDocumentEditor: DocumentEditorScreen,
  MistakesExport: ExportScreen,
};

export function RootNavigator() {
  const { restoring, token } = useAuth();

  if (restoring) {
    return (
      <View style={styles.loading}>
        <ActivityIndicator size="large" color={colors.primary} />
      </View>
    );
  }

  return (
    <NavigationContainer>
      {token ? (
        <Stack.Navigator initialRouteName="Home">
          {MODULE_REGISTRY.flatMap((m) => m.routes).map((route) => {
            const Comp = SCREEN_COMPONENTS[route.name];
            if (!Comp) return null;
            return (
              <Stack.Screen
                key={route.name}
                name={route.name as keyof RootStackParamList}
                component={Comp}
                options={{ title: route.title, headerShown: route.headerShown ?? true }}
              />
            );
          })}
        </Stack.Navigator>
      ) : (
        <Stack.Navigator initialRouteName="Login">
          <Stack.Screen name="Login" component={LoginScreen} options={{ headerShown: false }} />
          <Stack.Screen name="Register" component={RegisterScreen} options={{ title: "注册", headerBackTitle: "返回" }} />
        </Stack.Navigator>
      )}
    </NavigationContainer>
  );
}

const styles = StyleSheet.create({
  loading: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: colors.bg },
});
