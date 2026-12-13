#!/usr/bin/env bash
set -euo pipefail

config_path="${GATE_BOOTSTRAP_CONFIG:?GATE_BOOTSTRAP_CONFIG is required}"

gate_url="$(jq -r '.gateUrl' "$config_path")"
domain="$(jq -r '.domain' "$config_path")"
display_name="$(jq -r '.displayName' "$config_path")"
secrets_dir="$(jq -r '.secretsDir' "$config_path")"
oidc_out_dir="$(jq -r '.oidcOutDir' "$config_path")"
gate_bin="$(jq -r '.gateBin' "$config_path")"
gate_config="$(jq -r '.gateConfig' "$config_path")"
admin_name="$(jq -r '.admin.name' "$config_path")"
admin_display="$(jq -r '.admin.displayName' "$config_path")"
admin_mail="$(jq -r '.admin.mail' "$config_path")"

write_atomic() {
  local path="$1" content="$2" mode="${3:-0600}" tmp
  mkdir -p "$(dirname "$path")"
  tmp="${path}.$$.tmp"
  printf '%s' "$content" > "$tmp"
  chmod "$mode" "$tmp"
  mv -f "$tmp" "$path"
}

read_trimmed() {
  local path="$1"
  [[ -r "$path" ]] || return 0
  tr -d '\r\n' < "$path" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//'
}

urlencode() {
  jq -rn --arg v "$1" '$v | @uri'
}

# Wait until embedded Kanidm responds on /status.
wait_for_ready() {
  local i
  for i in $(seq 1 240); do
    if curl -fsS --max-time 2 "${gate_url}/status" >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.25
  done
  echo "gate did not become ready at ${gate_url}/status within 60s" >&2
  return 1
}

recover_account() {
  local account="$1" out pw
  out="$("$gate_bin" -f "$gate_config" admin kanidm recover-account "$account" --json)"
  pw="$(printf '%s' "$out" | jq -r '.password // empty')"
  [[ -n "$pw" ]] || { echo "recover-account ${account} returned no password" >&2; return 1; }
  printf '%s' "$pw"
}

login_password() {
  local user="$1" pw="$2" hdr body sid tok
  hdr="$(mktemp)"
  body="$(mktemp)"
  trap 'rm -f "$hdr" "$body"' RETURN

  local init_body
  init_body="$(jq -cn --arg u "$user" '{step:{init2:{username:$u,issue:"token",privileged:true}}}')"
  local code
  code="$(curl -sS -D "$hdr" -o "$body" -w '%{http_code}' -X POST \
    -H 'content-type: application/json' -d "$init_body" "${gate_url}/v1/auth")"
  [[ "$code" == 2* ]] || return 1
  sid="$(awk -F': ' 'tolower($1)=="x-kanidm-auth-session-id"{gsub(/\r/,"",$2); print $2; exit}' "$hdr")"
  [[ -n "$sid" ]] || sid="$(jq -r '.sessionid // empty' "$body")"
  [[ -n "$sid" ]] || return 1

  code="$(curl -sS -o "$body" -w '%{http_code}' -X POST \
    -H 'content-type: application/json' -H "x-kanidm-auth-session-id: ${sid}" \
    -d '{"step":{"begin":"password"}}' "${gate_url}/v1/auth")"
  [[ "$code" == 2* ]] || return 1

  local cred_body
  cred_body="$(jq -cn --arg p "$pw" '{step:{cred:{password:$p}}}')"
  code="$(curl -sS -o "$body" -w '%{http_code}' -X POST \
    -H 'content-type: application/json' -H "x-kanidm-auth-session-id: ${sid}" \
    -d "$cred_body" "${gate_url}/v1/auth")"
  [[ "$code" == 2* ]] || return 1
  tok="$(jq -r '.state.success // empty' "$body")"
  [[ -n "$tok" ]] || return 1
  printf '%s' "$tok"
}

ensure_login() {
  local account="$1" secret_path existing tok pw
  secret_path="${secrets_dir}/${account}"
  existing="$(read_trimmed "$secret_path")"
  if [[ -n "$existing" ]]; then
    if tok="$(login_password "$account" "$existing")"; then
      printf '%s' "$tok"
      return 0
    fi
  fi
  pw="$(recover_account "$account")"
  write_atomic "$secret_path" "${pw}"$'\n' 0600
  if ! tok="$(login_password "$account" "$pw")"; then
    echo "failed to log into embedded Kanidm as ${account} after recovery" >&2
    return 1
  fi
  printf '%s' "$tok"
}

API_STATUS=""
API_BODY=""

api() {
  local token="$1" method="$2" path="$3" body="${4:-}" ok_codes="${5:-200,201,204}" tmp
  tmp="$(mktemp)"
  local -a args=(-sS -o "$tmp" -w '%{http_code}' -X "$method" -H "authorization: Bearer ${token}")
  if [[ -n "$body" ]]; then
    args+=(-H 'content-type: application/json' -d "$body")
  fi
  API_STATUS="$(curl "${args[@]}" "${gate_url}${path}")"
  API_BODY="$(cat "$tmp")"
  rm -f "$tmp"
  if [[ ",${ok_codes}," != *",${API_STATUS},"* ]]; then
    echo "${method} ${path} -> ${API_STATUS}: ${API_BODY:0:300}" >&2
    return 1
  fi
}

wait_for_ready

admin_token="$(ensure_login admin)"
api "$admin_token" PUT "/v1/domain/_attr/domain_display_name" "$(jq -cn --arg v "$display_name" '[$v]')"

idm_token="$(ensure_login idm_admin)"

# Ensure primary admin person and passkey minimum policy.
admin_enc="$(urlencode "$admin_name")"
api "$idm_token" GET "/v1/person/${admin_enc}" "" "200,404"
if [[ "$API_STATUS" == "404" || "$API_BODY" == "null" || -z "$API_BODY" ]]; then
  api "$idm_token" POST "/v1/person" \
    "$(jq -cn --arg n "$admin_name" --arg d "$admin_display" '{attrs:{name:[$n],displayname:[$d]}}')"
fi
api "$idm_token" PATCH "/v1/person/${admin_enc}" \
  "$(jq -cn --arg d "$admin_display" --arg m "$admin_mail" '{attrs:{displayname:[$d],mail:[$m]}}')"
api "$idm_token" PUT "/v1/group/idm_all_persons/_attr/credential_type_minimum" '["passkey"]'

# Provision per-site user and admin groups.
declare -A wanted_groups=()
while IFS= read -r grp; do
  [[ -n "$grp" ]] || continue
  wanted_groups["${grp}_users"]=1
  wanted_groups["${grp}_admins"]=1
done < <(jq -r '.sites[].group' "$config_path")

for g in "${!wanted_groups[@]}"; do
  g_enc="$(urlencode "$g")"
  api "$idm_token" GET "/v1/group/${g_enc}" "" "200,404"
  if [[ "$API_STATUS" == "404" || "$API_BODY" == "null" || -z "$API_BODY" ]]; then
    api "$idm_token" POST "/v1/group" "$(jq -cn --arg g "$g" '{attrs:{name:[$g]}}')"
  fi
  api "$idm_token" POST "/v1/group/${g_enc}/_attr/member" "$(jq -cn --arg u "$admin_name" '[$u]')" "200,400,409"
done

mkdir -p "${oidc_out_dir}/containers"

# Provision OAuth2 clients, scopemaps, claimmaps, and exported container env files.
declare -A wanted_sites=()
declare -A wanted_containers=()
site_count="$(jq '.sites | length' "$config_path")"

for ((idx = 0; idx < site_count; idx++)); do
  site_json="$(jq -c ".sites[${idx}]" "$config_path")"
  s_id="$(printf '%s' "$site_json" | jq -r '.id')"
  s_name="$(printf '%s' "$site_json" | jq -r '.name')"
  s_landing="$(printf '%s' "$site_json" | jq -r '.landing')"
  s_group="$(printf '%s' "$site_json" | jq -r '.group')"
  s_container="$(printf '%s' "$site_json" | jq -r '.container // empty')"
  s_enc="$(urlencode "$s_id")"
  wanted_sites["$s_id"]=1

  api "$idm_token" GET "/v1/oauth2/${s_enc}" "" "200,404"
  if [[ "$API_STATUS" == "404" || "$API_BODY" == "null" || -z "$API_BODY" ]]; then
    api "$idm_token" POST "/v1/oauth2/_basic" \
      "$(jq -cn --arg id "$s_id" --arg n "$s_name" --arg l "$s_landing" \
        '{attrs:{name:[$id],displayname:[$n],oauth2_rs_origin_landing:[$l],oauth2_strict_redirect_uri:["true"]}}')"
  fi

  api "$idm_token" PATCH "/v1/oauth2/${s_enc}" \
    "$(jq -cn --arg n "$s_name" --arg l "$s_landing" \
      '{attrs:{displayname:[$n],oauth2_rs_origin_landing:[$l],oauth2_strict_redirect_uri:["true"],oauth2_prefer_short_username:["true"]}}')"

  while IFS= read -r cb; do
    [[ -n "$cb" ]] || continue
    api "$idm_token" POST "/v1/oauth2/${s_enc}/_attr/oauth2_rs_origin" "$(jq -cn --arg c "$cb" '[$c]')" "200,400,409"
  done < <(printf '%s' "$site_json" | jq -r '.callbacks[]')

  api "$idm_token" POST "/v1/oauth2/${s_enc}/_scopemap/$(urlencode "${s_group}_users")" '["openid","email","profile"]'

  while IFS=$'\t' read -r claim grp vals; do
    [[ -n "$claim" ]] || continue
    api "$idm_token" POST "/v1/oauth2/${s_enc}/_claimmap/$(urlencode "$claim")/$(urlencode "$grp")" "$vals"
  done < <(printf '%s' "$site_json" | jq -r --arg g "$s_group" '
    ({($g + "_role"): {($g + "_admins"): ["admin"]}} + (.claimMaps // {}))
    | to_entries[]
    | .key as $claim
    | (.value | to_entries[])
    | [$claim, .key, (.value | tojson)] | @tsv
  ')

  api "$idm_token" GET "/v1/oauth2/${s_enc}/_basic_secret"
  client_secret="$(printf '%s' "$API_BODY" | jq -r 'if type == "string" then . else empty end' | tr -d '\r\n')"
  [[ -n "$client_secret" ]] || { echo "missing basic secret for oauth2 client ${s_id}" >&2; exit 1; }

  if [[ -n "$s_container" ]]; then
    wanted_containers["$s_container"]=1
    cookie_path="${oidc_out_dir}/${s_id}-cookie"
    cookie_secret="$(read_trimmed "$cookie_path")"
    if [[ -z "$cookie_secret" ]]; then
      cookie_secret="$(openssl rand -hex 16)"
      write_atomic "$cookie_path" "${cookie_secret}"$'\n' 0600
    fi
    container_dir="${oidc_out_dir}/containers/${s_container}"
    install -d -m 0750 "$container_dir"
    write_atomic "${container_dir}/proxy.env" \
      "OAUTH2_PROXY_CLIENT_SECRET=${client_secret}"$'\n'"OAUTH2_PROXY_COOKIE_SECRET=${cookie_secret}"$'\n' 0640
  fi
done

# Prune retired OAuth2 clients, unused groups, and stale exported oidc-out entries.
retired_re='^(id|cache|ci|build|gitea|git|s3|storage|search|status|vault|work|skill|wing|tunnet|innernet|ca)$'
pruned_clients=()
pruned_groups=()

if api "$idm_token" GET "/v1/oauth2" "" "200,403,404" && [[ "$API_STATUS" == "200" ]]; then
  while IFS=$'\t' read -r cname is_managed; do
    [[ -n "$cname" ]] || continue
    [[ -z "${wanted_sites[$cname]:-}" ]] || continue
    if [[ "$is_managed" == "true" || "$cname" =~ $retired_re ]]; then
      if api "$idm_token" DELETE "/v1/oauth2/$(urlencode "$cname")" "" "200,204,400,403,404"; then
        [[ "$API_STATUS" == "200" || "$API_STATUS" == "204" ]] && pruned_clients+=("$cname")
      fi
    fi
  done < <(printf '%s' "$API_BODY" | jq -r '
    if type == "array" then .[] |
      (.attrs.name[0] // empty) as $n |
      (((.attrs.oauth2_rs_origin_landing // []) + (.attrs.oauth2_rs_origin // [])) | any(strings; contains(".bresilla.com"))) as $m |
      "\($n)\t\($m)"
    else empty end
  ')
fi

if api "$idm_token" GET "/v1/group" "" "200,403,404" && [[ "$API_STATUS" == "200" ]]; then
  while IFS= read -r gname; do
    [[ -n "$gname" ]] || continue
    [[ -z "${wanted_groups[$gname]:-}" ]] || continue
    [[ "$gname" != idm_* && "$gname" != system_* ]] || continue
    if [[ "$gname" == *_users || "$gname" == *_admins ]]; then
      if api "$idm_token" DELETE "/v1/group/$(urlencode "$gname")" "" "200,204,400,403,404"; then
        [[ "$API_STATUS" == "200" || "$API_STATUS" == "204" ]] && pruned_groups+=("$gname")
      fi
    fi
  done < <(printf '%s' "$API_BODY" | jq -r 'if type == "array" then .[].attrs.name[0] // empty else empty end')
fi

declare -A wanted_out=(["containers"]=1)
for s_id in "${!wanted_sites[@]}"; do
  if jq -e --arg id "$s_id" '.sites[] | select(.id == $id and .container != null)' "$config_path" >/dev/null; then
    wanted_out["${s_id}-cookie"]=1
  fi
done
for entry in "$oidc_out_dir"/*; do
  [[ -e "$entry" ]] || continue
  base="$(basename "$entry")"
  [[ "$base" == *.tmp ]] && continue
  if [[ -z "${wanted_out[$base]:-}" ]]; then
    rm -rf "$entry" 2>/dev/null || true
  fi
done
for entry in "${oidc_out_dir}/containers"/*; do
  [[ -e "$entry" ]] || continue
  base="$(basename "$entry")"
  if [[ -z "${wanted_containers[$base]:-}" ]]; then
    rm -rf "$entry" 2>/dev/null || true
  fi
done

# Provision long-lived Gate PQ token and Kanidm service-account API token for halo.
gate_token_path="${secrets_dir}/gate-token"
if [[ -z "$(read_trimmed "$gate_token_path")" ]]; then
  tok="$("$gate_bin" -f "$gate_config" admin token create --sub halo-ui --admin --aud gate --ttl 3650d --name halo-ui)"
  tok="$(printf '%s' "$tok" | tr -d '\r\n')"
  [[ -n "$tok" ]] || { echo "gate admin token create returned empty token" >&2; exit 1; }
  write_atomic "$gate_token_path" "${tok}"$'\n' 0600
fi

kanidm_token_path="${secrets_dir}/kanidm-token"
if [[ -z "$(read_trimmed "$kanidm_token_path")" ]]; then
  api "$idm_token" POST "/v1/service_account" \
    '{"attrs":{"name":["halo_ui"],"displayname":["Halo UI"],"entry_managed_by":["idm_admins"]}}' \
    "200,201,400,409"
  api "$admin_token" PUT "/v1/service_account/halo_ui/_attr/entry_managed_by" '["idm_admins"]' "200,201,204,403"
  api "$idm_token" PUT "/v1/service_account/halo_ui/_attr/entry_managed_by" '["idm_admins"]' "200,201,204,403"
  api "$idm_token" POST "/v1/group/idm_admins/_attr/member" '["halo_ui"]' "200,201,204,400,409"
  api "$idm_token" POST "/v1/service_account/halo_ui/_api_token" \
    '{"label":"halo-ui","expiry":null,"read_write":true}' "200,201"
  kanidm_tok="$(printf '%s' "$API_BODY" | jq -r 'if type == "string" then . else empty end' | tr -d '\r\n')"
  [[ -n "$kanidm_tok" ]] || { echo "failed to mint Kanidm service account API token for halo_ui" >&2; exit 1; }
  write_atomic "$kanidm_token_path" "${kanidm_tok}"$'\n' 0600
fi

summary="gate-bootstrap: provisioned ${site_count} OAuth2 clients on ${domain}"
(( ${#pruned_clients[@]} )) && summary+=" (pruned clients: $(IFS=', '; echo "${pruned_clients[*]}"))"
(( ${#pruned_groups[@]} )) && summary+=" (pruned groups: $(IFS=', '; echo "${pruned_groups[*]}"))"
echo "$summary"
