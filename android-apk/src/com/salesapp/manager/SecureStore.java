package com.salesapp.manager;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.util.Log;

import java.security.KeyStore;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Small encrypted store for sync / Drive tokens.
 *
 * The values live in SharedPreferences as AES-GCM ciphertext; the AES key is
 * generated inside AndroidKeyStore and never leaves it.  Reads and writes are
 * synchronous so the WebView localStorage shim can intercept token keys without
 * making the whole app asynchronous.
 */
final class SecureStore {
    private static final String TAG = "SalesManager";
    private static final String PREFS = "salesapp_secrets";
    private static final String ALIAS = "salesapp_secret_v1";
    private static final String PREFIX = "enc_v1:";
    private static final int GCM_TAG_BITS = 128;
    private static final Object LOCK = new Object();

    private SecureStore() {}

    static String get(Context ctx, String name) {
        if (ctx == null || name == null) return null;
        synchronized (LOCK) {
            try {
                String raw = prefs(ctx).getString(prefKey(name), null);
                if (raw == null || !raw.startsWith(PREFIX)) return null;
                String body = raw.substring(PREFIX.length());
                int sep = body.indexOf(':');
                if (sep <= 0 || sep >= body.length() - 1) return null;
                byte[] iv = Base64.decode(body.substring(0, sep), Base64.NO_WRAP);
                byte[] data = Base64.decode(body.substring(sep + 1), Base64.NO_WRAP);
                Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
                c.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(GCM_TAG_BITS, iv));
                return new String(c.doFinal(data), "UTF-8");
            } catch (Throwable t) {
                Log.e(TAG, "SecureStore.get failed for " + name, t);
                return null;
            }
        }
    }

    static boolean set(Context ctx, String name, String value) {
        if (ctx == null || name == null) return false;
        if (value == null) return remove(ctx, name);
        synchronized (LOCK) {
            try {
                Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
                c.init(Cipher.ENCRYPT_MODE, key());
                byte[] encrypted = c.doFinal(value.getBytes("UTF-8"));
                String stored = PREFIX
                        + Base64.encodeToString(c.getIV(), Base64.NO_WRAP) + ":"
                        + Base64.encodeToString(encrypted, Base64.NO_WRAP);
                return prefs(ctx).edit().putString(prefKey(name), stored).commit();
            } catch (Throwable t) {
                Log.e(TAG, "SecureStore.set failed for " + name, t);
                return false;
            }
        }
    }

    static boolean remove(Context ctx, String name) {
        if (ctx == null || name == null) return false;
        synchronized (LOCK) {
            try {
                return prefs(ctx).edit().remove(prefKey(name)).commit();
            } catch (Throwable t) {
                Log.e(TAG, "SecureStore.remove failed for " + name, t);
                return false;
            }
        }
    }

    /** True when the AndroidKeyStore key can be created/opened on this device. */
    static boolean ready(Context ctx) {
        if (ctx == null) return false;
        synchronized (LOCK) {
            try {
                return key() != null;
            } catch (Throwable t) {
                return false;
            }
        }
    }

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static String prefKey(String name) {
        return "secret_" + name;
    }

    private static SecretKey key() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (!ks.containsAlias(ALIAS)) {
            KeyGenParameterSpec.Builder builder = new KeyGenParameterSpec.Builder(
                    ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setUserAuthenticationRequired(false)
                    .setRandomizedEncryptionRequired(true);
            KeyGenerator kg = KeyGenerator.getInstance(
                    KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            kg.init(builder.build());
            kg.generateKey();
        }
        SecretKey key = (SecretKey) ks.getKey(ALIAS, null);
        if (key == null) throw new IllegalStateException("secret key missing");
        return key;
    }
}
