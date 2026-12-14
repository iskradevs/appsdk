/* Сгенерировано из services/apps/internal/appapi/profile.json. Не редактировать вручную. */
export const appApiProfile = Object.freeze({
  "protocol": "app-api-v1",
  "api_version": "1",
  "openapi_version": "3.1.1",
  "issuer": "iskra-app-api",
  "token_type": "iskra-app-api+jwt",
  "service_path": "/__iskra_apps_api",
  "method_prefix": "/__iskra_app_api/methods/",
  "document_path": "/__iskra_app_api/openapi.json",
  "invocation_sources_header": "X-Iskra-App-API-Invocation-Sources",
  "operation_pattern": "^[a-z][a-z0-9_]*(\\.[a-z][a-z0-9_]*)*$",
  "max_document_bytes": 262144,
  "max_probe_report_bytes": 1048576,
  "max_args_bytes": 65536,
  "max_envelope_bytes": 98304,
  "max_result_bytes": 1048576,
  "max_page_size": 100,
  "max_methods": 100,
  "max_operation_length": 96,
  "max_schema_nodes": 1000,
  "max_schema_depth": 16,
  "max_summary_length": 160,
  "max_description_length": 2000,
  "call_timeout_ms": 10000,
  "token_ttl_ms": 15000,
  "clock_skew_ms": 2000,
  "max_concurrency": 64,
  "max_source_concurrency": 8,
  "max_token_bytes": 16384,
  "max_action_key_bytes": 128,
  "max_error_path_length": 256,
  "schema_node_schema": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "type": "object",
    "additionalProperties": false,
    "$defs": {
      "typeName": {
        "type": "string",
        "enum": [
          "object",
          "array",
          "string",
          "number",
          "integer",
          "boolean",
          "null"
        ]
      },
      "count": {
        "type": "integer",
        "minimum": 0,
        "maximum": 2147483647
      },
      "subschema": {
        "type": [
          "object",
          "boolean"
        ]
      }
    },
    "properties": {
      "type": {
        "anyOf": [
          {
            "$ref": "#/$defs/typeName"
          },
          {
            "type": "array",
            "minItems": 2,
            "maxItems": 2,
            "uniqueItems": true,
            "items": {
              "$ref": "#/$defs/typeName"
            }
          }
        ]
      },
      "properties": {
        "type": "object",
        "propertyNames": {
          "not": {
            "const": "__proto__"
          }
        }
      },
      "required": {
        "type": "array",
        "items": {
          "type": "string"
        },
        "uniqueItems": true
      },
      "additionalProperties": {
        "$ref": "#/$defs/subschema"
      },
      "$ref": {
        "type": "string"
      },
      "items": {
        "$ref": "#/$defs/subschema"
      },
      "enum": {
        "type": "array",
        "minItems": 1,
        "uniqueItems": true
      },
      "const": {},
      "minimum": {
        "type": "number"
      },
      "maximum": {
        "type": "number"
      },
      "exclusiveMinimum": {
        "type": "number"
      },
      "exclusiveMaximum": {
        "type": "number"
      },
      "minLength": {
        "$ref": "#/$defs/count"
      },
      "maxLength": {
        "$ref": "#/$defs/count"
      },
      "minItems": {
        "$ref": "#/$defs/count"
      },
      "maxItems": {
        "$ref": "#/$defs/count"
      },
      "title": {
        "type": "string"
      },
      "description": {
        "type": "string"
      },
      "examples": {
        "type": "array"
      }
    }
  }
} as const);
