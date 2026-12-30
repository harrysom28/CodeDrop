import { PlayGate } from '@/components/PlayGate';
import { TabIcon } from '@/components/TabIcons';
import { theme } from '@/theme';
import { takeLink } from '@/lib/pendingLink';
import { router, Tabs } from 'expo-router';
import { useEffect } from 'react';
import { Text } from 'react-native';

function Label({ name, focused }: { name: string; focused: boolean }) {
  return (
    <Text style={{ fontFamily: theme.font.uiMed, fontSize: 12, color: focused ? theme.accent : theme.textMuted }}>
      {name}
    </Text>
  );
}

export default function TabsLayout() {
  // Someone who tapped a link before signing in goes where it pointed.
  useEffect(() => {
    const link = takeLink();
    if (link) router.push(link as never);
  }, []);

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
        name="play"
        options={{
          title: 'Play',
          tabBarIcon: ({ focused }) => <TabIcon name="play" focused={focused} />,
          tabBarLabel: ({ focused }) => <Label name="Play" focused={focused} />,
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
