{{- define "simple-wiki.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "simple-wiki.fullname" -}}
{{- if .Values.fullnameOverride -}}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- $name := default .Chart.Name .Values.nameOverride -}}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}

{{- define "simple-wiki.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "simple-wiki.labels" -}}
helm.sh/chart: {{ include "simple-wiki.chart" . }}
app.kubernetes.io/name: {{ include "simple-wiki.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end -}}

{{- define "simple-wiki.selectorLabels" -}}
app.kubernetes.io/name: {{ include "simple-wiki.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{- define "simple-wiki.serviceAccountName" -}}
{{- if .Values.serviceAccount.create -}}
{{- default (include "simple-wiki.fullname" .) .Values.serviceAccount.name -}}
{{- else -}}
{{- default "default" .Values.serviceAccount.name -}}
{{- end -}}
{{- end -}}

{{- define "simple-wiki.secretName" -}}
{{- if .Values.secrets.existingSecret -}}
{{- .Values.secrets.existingSecret -}}
{{- else -}}
{{- include "simple-wiki.fullname" . -}}
{{- end -}}
{{- end -}}

{{- define "simple-wiki.appServiceName" -}}
{{- printf "%s-app" (include "simple-wiki.fullname" .) -}}
{{- end -}}

{{- define "simple-wiki.mcpName" -}}
{{- printf "%s-mcp" (include "simple-wiki.fullname" .) -}}
{{- end -}}

{{- define "simple-wiki.mcpWikiBaseUrl" -}}
{{- if .Values.mcp.wikiBaseUrl -}}
{{- .Values.mcp.wikiBaseUrl -}}
{{- else -}}
{{- printf "http://%s:%v" (include "simple-wiki.appServiceName" .) .Values.service.port -}}
{{- end -}}
{{- end -}}

{{- define "simple-wiki.evalRunnerName" -}}
{{- printf "%s-eval-runner" (include "simple-wiki.fullname" .) -}}
{{- end -}}

{{/* 실행기가 부르는 위키 주소(비우면 클러스터 안의 앱 서비스) */}}
{{- define "simple-wiki.evalRunnerWikiUrl" -}}
{{- if .Values.evalRunner.wikiUrl -}}
{{- .Values.evalRunner.wikiUrl -}}
{{- else -}}
{{- printf "http://%s:%v" (include "simple-wiki.appServiceName" .) .Values.service.port -}}
{{- end -}}
{{- end -}}

{{/* 실행기가 부르는 MCP 주소(비우면 클러스터 안의 MCP 서비스 + /mcp) */}}
{{- define "simple-wiki.evalRunnerMcpUrl" -}}
{{- if .Values.evalRunner.mcpUrl -}}
{{- .Values.evalRunner.mcpUrl -}}
{{- else -}}
{{- printf "http://%s:%v/mcp" (include "simple-wiki.mcpName" .) .Values.mcp.service.port -}}
{{- end -}}
{{- end -}}

{{/* MCP가 보호 리소스 메타데이터로 알리는 Keycloak issuer (비우면 웹 로그인과 같은 realm) */}}
{{- define "simple-wiki.mcpOAuthIssuer" -}}
{{- default .Values.config.keycloakIssuer .Values.mcp.oauth.issuer -}}
{{- end -}}

{{/* 앱 컨테이너 환경변수(deployment와 migrate Job이 공유) */}}
{{- define "simple-wiki.appEnv" -}}
- name: HOSTNAME
  value: "0.0.0.0"
- name: PORT
  value: "3000"
- name: NODE_ENV
  value: "production"
- name: AUTH_URL
  value: {{ .Values.config.authUrl | quote }}
- name: AUTH_KEYCLOAK_ID
  value: {{ .Values.config.keycloakId | quote }}
- name: AUTH_KEYCLOAK_ISSUER
  value: {{ .Values.config.keycloakIssuer | quote }}
{{- if .Values.config.keycloakCA }}
- name: NODE_EXTRA_CA_CERTS
  value: /etc/ssl/keycloak-ca/ca.pem
{{- end }}
{{- if .Values.config.adminGroup }}
- name: WIKI_ADMIN_GROUP
  value: {{ .Values.config.adminGroup | quote }}
{{- end }}
{{- if .Values.config.oauth.allowedAzp }}
- name: WIKI_OAUTH_AUDIENCE
  value: {{ required "config.oauth.audience is required when config.oauth.allowedAzp is set" .Values.config.oauth.audience | quote }}
- name: WIKI_OAUTH_ALLOWED_AZP
  value: {{ .Values.config.oauth.allowedAzp | quote }}
{{- if .Values.config.oauth.issuer }}
- name: WIKI_OAUTH_ISSUER
  value: {{ .Values.config.oauth.issuer | quote }}
{{- end }}
{{- if .Values.config.oauth.clientLabels }}
- name: WIKI_OAUTH_CLIENT_LABELS
  value: {{ .Values.config.oauth.clientLabels | quote }}
{{- end }}
{{- end }}
- name: EVAL_TIME_ZONE
  value: {{ .Values.config.evalTimeZone | quote }}
- name: ATTACHMENTS_DIR
  value: {{ .Values.config.attachmentsDir | quote }}
- name: STORAGE_DRIVER
  value: {{ .Values.storage.driver | quote }}
{{- if eq .Values.storage.driver "s3" }}
- name: S3_ENDPOINT
  value: {{ required "storage.s3.endpoint is required when storage.driver=s3" .Values.storage.s3.endpoint | quote }}
- name: S3_BUCKET
  value: {{ required "storage.s3.bucket is required when storage.driver=s3" .Values.storage.s3.bucket | quote }}
- name: S3_REGION
  value: {{ .Values.storage.s3.region | quote }}
- name: S3_FORCE_PATH_STYLE
  value: {{ .Values.storage.s3.forcePathStyle | quote }}
- name: S3_ACCESS_KEY_ID
  valueFrom:
    secretKeyRef:
      name: {{ include "simple-wiki.secretName" . }}
      key: {{ .Values.secrets.keys.s3AccessKeyId }}
- name: S3_SECRET_ACCESS_KEY
  valueFrom:
    secretKeyRef:
      name: {{ include "simple-wiki.secretName" . }}
      key: {{ .Values.secrets.keys.s3SecretAccessKey }}
{{- end }}
- name: AUTH_SECRET
  valueFrom:
    secretKeyRef:
      name: {{ include "simple-wiki.secretName" . }}
      key: {{ .Values.secrets.keys.authSecret }}
- name: DATABASE_URL
  valueFrom:
    secretKeyRef:
      name: {{ include "simple-wiki.secretName" . }}
      key: {{ .Values.secrets.keys.databaseUrl }}
- name: AUTH_KEYCLOAK_SECRET
  valueFrom:
    secretKeyRef:
      name: {{ include "simple-wiki.secretName" . }}
      key: {{ .Values.secrets.keys.keycloakSecret }}
{{- end -}}
