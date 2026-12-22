import { PlayGate } from '@/components/PlayGate';
import { TabIcon } from '@/components/TabIcons';
import { theme } from '@/theme';
import { Tabs } from 'expo-router';
import { Text } from 'react-native';

function Label({ name, focused }: { name: string; focused: boolean }) {
  return (
    <Text style={{ fontFamily: theme.font.uiMed, fontSize: 12, color: focused ? theme.accent : theme.textMuted }}>
      {name}
    </Text>
  );
}

export default function TabsLayout() {
  return (
    <Tabs
      screenLayout={({ children, route }) => (route.name === 'me' ? <>{children}</> : <PlayGate>{children}</PlayGate>)}
      screenOptions={{
        headerStyle: { backgroundColor: theme.bg },
        headerTintColor: theme.text,
        headerTitleStyle: { fontFamily: theme.font.uiSemi },
        headerShadowVisible: false,
        sceneStyle: { backgroundColor: theme.bg },
        tabBarStyle: {
          backgroundColor: theme.surface,
          borderTopColor: theme.border,
          minHeight: 56,
        },
        tabBarActiveTintColor: theme.accent,
        tabBarInactiveTintColor: theme.textMuted,
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: 'Feed',
          headerShown: false,
          tabBarIcon: ({ focused }) => <TabIcon name="feed" focused={focused} />,
          tabBarLabel: ({ focused }) => <Label name="Feed" focused={focused} />,
        }}
      />
      <Tabs.Screen
        name="rooms"
        options={{
          title: 'Rooms',
          tabBarIcon: ({ focused }) => <TabIcon name="rooms" focused={focused} />,
          tabBarLabel: ({ focused }) => <Label name="Rooms" focused={focused} />,
        }}
      />
      <Tabs.Screen
        name="leaders"
        options={{
          title: 'Leaders',
          tabBarIcon: ({ focused }) => <TabIcon name="leaders" focused={focused} />,
          tabBarLabel: ({ focused }) => <Label name="Leaders" focused={focused} />,
        }}
      />
      <Tabs.Screen
        name="convert"
        options={{
          title: 'Convert',
          tabBarIcon: ({ focused }) => <TabIcon name="convert" focused={focused} />,
          tabBarLabel: ({ focused }) => <Label name="Convert" focused={focused} />,
        }}
      />
      <Tabs.Screen
        name="me"
        options={{
          title: 'Me',
          tabBarIcon: ({ focused }) => <TabIcon name="me" focused={focused} />,
          tabBarLabel: ({ focused }) => <Label name="Me" focused={focused} />,
        }}
      />
    </Tabs>
  );
}
