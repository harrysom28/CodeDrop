import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { chunkedStorage, type KeyValueStore } from './chunkedStorage';

const keychain = chunkedStorage({
  getItem: (key) => SecureStore.getItemAsync(key),
  setItem: (key, value) => SecureStore.setItemAsync(key, value),
  removeItem: (key) => SecureStore.deleteItemAsync(key),
});

/** Sign-in tokens, in the iOS Keychain / Android Keystore. Browsers have no equivalent. */
export const tokenStorage: KeyValueStore =
  Platform.OS === 'web'
    ? AsyncStorage
    : {
        async getItem(key) {
          const value = await keychain.getItem(key);
          if (value !== null) return value;
          // Earlier builds kept tokens in plain storage: move them across, then erase the copy.
          const old = await AsyncStorage.getItem(key);
          if (old === null) return null;
          await keychain.setItem(key, old);
          await AsyncStorage.removeItem(key);
          return old;
        },
        setItem: keychain.setItem,
        async removeItem(key) {
          await keychain.removeItem(key);
          await AsyncStorage.removeItem(key);
        },
      };
