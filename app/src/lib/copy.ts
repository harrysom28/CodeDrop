import { track } from '@/lib/analytics';
import { BOOKIE_LINKS, bookieLink, type Bookie } from '@codedrop/shared';
import * as Clipboard from 'expo-clipboard';
import { Linking } from 'react-native';

export async function copyCode(code: string, props: Record<string, unknown>) {
  await Clipboard.setStringAsync(code);
  track('copy_completed', props);
}

/** Opens the bookie, with the slip loaded where it supports that. Leave `code` out if it belongs to another bookie. */
export async function openBookie(bookie: string, code?: string) {
  if (!(bookie in BOOKIE_LINKS)) return;
  track('bookie_opened', { bookie });
  await Linking.openURL(bookieLink(bookie as Bookie, code));
}
