{{- define "pulseops.fullname" -}}{{ .Release.Name }}{{- end -}}
{{- define "pulseops.labels" -}}
app: {{ include "pulseops.fullname" . }}
app.kubernetes.io/name: pulseops
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Values.image.tag | default .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end -}}
