output "namespace" {
  description = "Namespace of the preview environment."
  value       = kubernetes_namespace_v1.preview.metadata[0].name
}
