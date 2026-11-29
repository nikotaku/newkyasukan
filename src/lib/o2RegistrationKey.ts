// 02のセラピスト登録（/cast-register/）の人間確認（Cloudflare Turnstile）を、キャスカンの自動作成だけ省くための合言葉。
// キャスカンは登録の送信に X-ZR-Registration-Key: <合言葉> を付ける（Edge Function o2-control）。
// 02の運営側のサーバーで、下の見本のように「合言葉が一致したら Turnstile の確認を飛ばす」ようにする。
// 合言葉は Vault の o2_registration_key（RPC create_o2_registration_key で作る・画面に1回だけ出す）。

export const O2_REGISTRATION_KEY_HEADER = "X-ZR-Registration-Key";

/** 02側（PHP）に入れる見本。合言葉はサーバーの環境変数 ZR_REGISTRATION_KEY に入れる（コードには直接書かない） */
export const O2_REGISTRATION_KEY_PHP = `<?php
// cast-register の POST 処理で、Turnstile の確認の直前に入れる
function zr_registration_trusted(): bool {
    $expected = getenv('ZR_REGISTRATION_KEY');
    $sent = $_SERVER['HTTP_X_ZR_REGISTRATION_KEY'] ?? '';
    return is_string($expected) && strlen($expected) >= 32 && is_string($sent)
        && hash_equals($expected, $sent);
}

if (!zr_registration_trusted()) {
    // ↓ここに今までの Turnstile の確認（cf-turnstile-response の siteverify）をそのまま置く
}
// 合言葉が一致したときも、メール認証・運営の審査は今まで通り行う
`;

/** 合言葉の形（create_o2_registration_key が作る形：zr_ + 48桁の16進） */
export const isO2RegistrationKey = (value: string) => /^zr_[0-9a-f]{48}$/.test(value);
