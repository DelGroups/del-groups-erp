export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  public: {
    Tables: {
      accounting_periods: {
        Row: {
          closed_at: string | null
          closed_by: string | null
          created_at: string
          id: string
          note: string | null
          period_month: number
          period_year: number
          status: string
        }
        Insert: {
          closed_at?: string | null
          closed_by?: string | null
          created_at?: string
          id?: string
          note?: string | null
          period_month: number
          period_year: number
          status?: string
        }
        Update: {
          closed_at?: string | null
          closed_by?: string | null
          created_at?: string
          id?: string
          note?: string | null
          period_month?: number
          period_year?: number
          status?: string
        }
        Relationships: []
      }
      accounts: {
        Row: {
          balance: number | null
          balance_fc: number
          coa_id: string | null
          code: string
          created_at: string | null
          currency_code: string
          id: string
          is_vat_account: boolean
          name: string
          type: string | null
        }
        Insert: {
          balance?: number | null
          balance_fc?: number
          coa_id?: string | null
          code: string
          created_at?: string | null
          currency_code?: string
          id?: string
          is_vat_account?: boolean
          name: string
          type?: string | null
        }
        Update: {
          balance?: number | null
          balance_fc?: number
          coa_id?: string | null
          code?: string
          created_at?: string | null
          currency_code?: string
          id?: string
          is_vat_account?: boolean
          name?: string
          type?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "accounts_coa_id_fkey"
            columns: ["coa_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "accounts_coa_id_fkey"
            columns: ["coa_id"]
            isOneToOne: false
            referencedRelation: "gl_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "accounts_currency_code_fkey"
            columns: ["currency_code"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
        ]
      }
      activities: {
        Row: {
          activity_type: string
          assigned_to: string | null
          created_at: string
          created_by: string | null
          done_at: string | null
          done_by: string | null
          due_date: string
          id: string
          note: string | null
          res_id: string
          res_model: string
          summary: string
          updated_at: string
        }
        Insert: {
          activity_type?: string
          assigned_to?: string | null
          created_at?: string
          created_by?: string | null
          done_at?: string | null
          done_by?: string | null
          due_date: string
          id?: string
          note?: string | null
          res_id: string
          res_model: string
          summary: string
          updated_at?: string
        }
        Update: {
          activity_type?: string
          assigned_to?: string | null
          created_at?: string
          created_by?: string | null
          done_at?: string | null
          done_by?: string | null
          due_date?: string
          id?: string
          note?: string | null
          res_id?: string
          res_model?: string
          summary?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "activities_activity_type_fkey"
            columns: ["activity_type"]
            isOneToOne: false
            referencedRelation: "activity_types"
            referencedColumns: ["code"]
          },
        ]
      }
      activity_types: {
        Row: {
          active: boolean
          code: string
          created_at: string
          default_days: number
          icon: string
          name: string | null
          sequence: number
        }
        Insert: {
          active?: boolean
          code: string
          created_at?: string
          default_days?: number
          icon?: string
          name?: string | null
          sequence?: number
        }
        Update: {
          active?: boolean
          code?: string
          created_at?: string
          default_days?: number
          icon?: string
          name?: string | null
          sequence?: number
        }
        Relationships: []
      }
      ai_conversations: {
        Row: {
          context: Json | null
          created_at: string
          id: string
          title: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          context?: Json | null
          created_at?: string
          id?: string
          title?: string | null
          updated_at?: string
          user_id?: string
        }
        Update: {
          context?: Json | null
          created_at?: string
          id?: string
          title?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      ai_messages: {
        Row: {
          content: string
          conversation_id: string
          created_at: string
          id: string
          model: string | null
          role: string
          steps: Json
          tier: string | null
          user_id: string
        }
        Insert: {
          content: string
          conversation_id: string
          created_at?: string
          id?: string
          model?: string | null
          role: string
          steps?: Json
          tier?: string | null
          user_id?: string
        }
        Update: {
          content?: string
          conversation_id?: string
          created_at?: string
          id?: string
          model?: string | null
          role?: string
          steps?: Json
          tier?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "ai_messages_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "ai_conversations"
            referencedColumns: ["id"]
          },
        ]
      }
      ai_usage_log: {
        Row: {
          cache_read_tokens: number
          cache_write_tokens: number
          conversation_id: string | null
          cost_usd: number | null
          created_at: string
          id: string
          input_tokens: number
          latency_ms: number | null
          model: string | null
          output_tokens: number
          route_reason: string | null
          source: string
          status: string
          tier: string | null
          tool_calls: number
          user_id: string
        }
        Insert: {
          cache_read_tokens?: number
          cache_write_tokens?: number
          conversation_id?: string | null
          cost_usd?: number | null
          created_at?: string
          id?: string
          input_tokens?: number
          latency_ms?: number | null
          model?: string | null
          output_tokens?: number
          route_reason?: string | null
          source?: string
          status?: string
          tier?: string | null
          tool_calls?: number
          user_id?: string
        }
        Update: {
          cache_read_tokens?: number
          cache_write_tokens?: number
          conversation_id?: string | null
          cost_usd?: number | null
          created_at?: string
          id?: string
          input_tokens?: number
          latency_ms?: number | null
          model?: string | null
          output_tokens?: number
          route_reason?: string | null
          source?: string
          status?: string
          tier?: string | null
          tool_calls?: number
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "ai_usage_log_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "ai_conversations"
            referencedColumns: ["id"]
          },
        ]
      }
      assistant_briefings: {
        Row: {
          all_well: boolean
          body: string
          created_at: string
          day: string
          facts: Json
          id: string
          language: string
          links: Json
          model: string | null
          seen_at: string | null
          user_id: string
        }
        Insert: {
          all_well?: boolean
          body: string
          created_at?: string
          day: string
          facts?: Json
          id?: string
          language: string
          links?: Json
          model?: string | null
          seen_at?: string | null
          user_id: string
        }
        Update: {
          all_well?: boolean
          body?: string
          created_at?: string
          day?: string
          facts?: Json
          id?: string
          language?: string
          links?: Json
          model?: string | null
          seen_at?: string | null
          user_id?: string
        }
        Relationships: []
      }
      assistant_memory: {
        Row: {
          body: string
          confidence: number
          created_at: string
          created_by: string | null
          evidence: Json
          expires_at: string | null
          id: string
          kind: string
          last_used_at: string | null
          scope: string
          source: string
          subject: string
          subject_id: string | null
          updated_at: string
          use_count: number
        }
        Insert: {
          body: string
          confidence?: number
          created_at?: string
          created_by?: string | null
          evidence?: Json
          expires_at?: string | null
          id?: string
          kind?: string
          last_used_at?: string | null
          scope: string
          source?: string
          subject: string
          subject_id?: string | null
          updated_at?: string
          use_count?: number
        }
        Update: {
          body?: string
          confidence?: number
          created_at?: string
          created_by?: string | null
          evidence?: Json
          expires_at?: string | null
          id?: string
          kind?: string
          last_used_at?: string | null
          scope?: string
          source?: string
          subject?: string
          subject_id?: string | null
          updated_at?: string
          use_count?: number
        }
        Relationships: []
      }
      assistant_memory_imports: {
        Row: {
          at: string
          name: string
          rows: number
        }
        Insert: {
          at?: string
          name: string
          rows?: number
        }
        Update: {
          at?: string
          name?: string
          rows?: number
        }
        Relationships: []
      }
      assistant_proposals: {
        Row: {
          amount: number
          conversation_id: string | null
          created_at: string
          decided_at: string | null
          error: string | null
          expires_at: string
          id: string
          idempotency_key: string
          kind: string
          payload: Json
          payload_hash: string
          result: Json | null
          second_confirm_required: boolean
          status: string
          summary: string
          user_id: string
        }
        Insert: {
          amount?: number
          conversation_id?: string | null
          created_at?: string
          decided_at?: string | null
          error?: string | null
          expires_at?: string
          id?: string
          idempotency_key: string
          kind: string
          payload: Json
          payload_hash: string
          result?: Json | null
          second_confirm_required?: boolean
          status?: string
          summary?: string
          user_id: string
        }
        Update: {
          amount?: number
          conversation_id?: string | null
          created_at?: string
          decided_at?: string | null
          error?: string | null
          expires_at?: string
          id?: string
          idempotency_key?: string
          kind?: string
          payload?: Json
          payload_hash?: string
          result?: Json | null
          second_confirm_required?: boolean
          status?: string
          summary?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "assistant_proposals_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "ai_conversations"
            referencedColumns: ["id"]
          },
        ]
      }
      assistant_watch_events: {
        Row: {
          action: string
          code: string
          created_at: string
          doc_type: string
          form: string
          id: string
          user_id: string
        }
        Insert: {
          action: string
          code: string
          created_at?: string
          doc_type: string
          form: string
          id?: string
          user_id?: string
        }
        Update: {
          action?: string
          code?: string
          created_at?: string
          doc_type?: string
          form?: string
          id?: string
          user_id?: string
        }
        Relationships: []
      }
      audit_alerts: {
        Row: {
          audit_log_id: string | null
          created_at: string
          email_status: string
          email_to: string | null
          id: string
          message: string
          module: string
          record_id: string | null
          table_name: string | null
          user_id: string | null
        }
        Insert: {
          audit_log_id?: string | null
          created_at?: string
          email_status?: string
          email_to?: string | null
          id?: string
          message: string
          module: string
          record_id?: string | null
          table_name?: string | null
          user_id?: string | null
        }
        Update: {
          audit_log_id?: string | null
          created_at?: string
          email_status?: string
          email_to?: string | null
          id?: string
          message?: string
          module?: string
          record_id?: string | null
          table_name?: string | null
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "audit_alerts_audit_log_id_fkey"
            columns: ["audit_log_id"]
            isOneToOne: false
            referencedRelation: "audit_logs"
            referencedColumns: ["id"]
          },
        ]
      }
      audit_logs: {
        Row: {
          action: string
          created_at: string
          id: string
          ip_address: unknown
          module: string
          new_values_json: Json | null
          old_values_json: Json | null
          record_id: string | null
          table_name: string | null
          user_id: string | null
        }
        Insert: {
          action: string
          created_at?: string
          id?: string
          ip_address?: unknown
          module: string
          new_values_json?: Json | null
          old_values_json?: Json | null
          record_id?: string | null
          table_name?: string | null
          user_id?: string | null
        }
        Update: {
          action?: string
          created_at?: string
          id?: string
          ip_address?: unknown
          module?: string
          new_values_json?: Json | null
          old_values_json?: Json | null
          record_id?: string | null
          table_name?: string | null
          user_id?: string | null
        }
        Relationships: []
      }
      budget_control_settings: {
        Row: {
          coa_id: string
          mode: string
          period: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          coa_id: string
          mode?: string
          period?: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          coa_id?: string
          mode?: string
          period?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "budget_control_settings_coa_id_fkey"
            columns: ["coa_id"]
            isOneToOne: true
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "budget_control_settings_coa_id_fkey"
            columns: ["coa_id"]
            isOneToOne: true
            referencedRelation: "gl_accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      budget_cycles: {
        Row: {
          created_at: string
          created_by: string | null
          fiscal_year: number
          id: string
          name: string
          note: string | null
          request_deadline: string | null
          status: string
          status_changed_at: string
          status_changed_by: string | null
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          fiscal_year: number
          id?: string
          name: string
          note?: string | null
          request_deadline?: string | null
          status?: string
          status_changed_at?: string
          status_changed_by?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string | null
          fiscal_year?: number
          id?: string
          name?: string
          note?: string | null
          request_deadline?: string | null
          status?: string
          status_changed_at?: string
          status_changed_by?: string | null
        }
        Relationships: []
      }
      budget_request_history: {
        Row: {
          action: string
          actor: string | null
          at: string
          cycle_id: string
          id: number
          new_status: string | null
          new_total: number | null
          old_status: string | null
          old_total: number | null
          reason: string | null
          request_id: string | null
        }
        Insert: {
          action: string
          actor?: string | null
          at?: string
          cycle_id: string
          id?: number
          new_status?: string | null
          new_total?: number | null
          old_status?: string | null
          old_total?: number | null
          reason?: string | null
          request_id?: string | null
        }
        Update: {
          action?: string
          actor?: string | null
          at?: string
          cycle_id?: string
          id?: number
          new_status?: string | null
          new_total?: number | null
          old_status?: string | null
          old_total?: number | null
          reason?: string | null
          request_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "budget_request_history_cycle_id_fkey"
            columns: ["cycle_id"]
            isOneToOne: false
            referencedRelation: "budget_cycles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "budget_request_history_request_id_fkey"
            columns: ["request_id"]
            isOneToOne: false
            referencedRelation: "budget_requests"
            referencedColumns: ["id"]
          },
        ]
      }
      budget_request_lines: {
        Row: {
          amounts: number[]
          coa_id: string
          comment: string | null
          id: string
          original_amounts: number[] | null
          request_id: string
          section: string
        }
        Insert: {
          amounts: number[]
          coa_id: string
          comment?: string | null
          id?: string
          original_amounts?: number[] | null
          request_id: string
          section: string
        }
        Update: {
          amounts?: number[]
          coa_id?: string
          comment?: string | null
          id?: string
          original_amounts?: number[] | null
          request_id?: string
          section?: string
        }
        Relationships: [
          {
            foreignKeyName: "budget_request_lines_coa_id_fkey"
            columns: ["coa_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "budget_request_lines_coa_id_fkey"
            columns: ["coa_id"]
            isOneToOne: false
            referencedRelation: "gl_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "budget_request_lines_request_id_fkey"
            columns: ["request_id"]
            isOneToOne: false
            referencedRelation: "budget_requests"
            referencedColumns: ["id"]
          },
        ]
      }
      budget_requests: {
        Row: {
          created_at: string
          cycle_id: string
          decided_at: string | null
          decided_by: string | null
          department_id: string
          id: string
          return_reason: string | null
          revenue_targets: boolean
          status: string
          submitted_at: string | null
          submitted_by: string | null
          updated_at: string
          updated_by: string | null
          version_id: string
        }
        Insert: {
          created_at?: string
          cycle_id: string
          decided_at?: string | null
          decided_by?: string | null
          department_id: string
          id?: string
          return_reason?: string | null
          revenue_targets?: boolean
          status?: string
          submitted_at?: string | null
          submitted_by?: string | null
          updated_at?: string
          updated_by?: string | null
          version_id: string
        }
        Update: {
          created_at?: string
          cycle_id?: string
          decided_at?: string | null
          decided_by?: string | null
          department_id?: string
          id?: string
          return_reason?: string | null
          revenue_targets?: boolean
          status?: string
          submitted_at?: string | null
          submitted_by?: string | null
          updated_at?: string
          updated_by?: string | null
          version_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "budget_requests_cycle_id_fkey"
            columns: ["cycle_id"]
            isOneToOne: false
            referencedRelation: "budget_cycles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "budget_requests_department_id_fkey"
            columns: ["department_id"]
            isOneToOne: false
            referencedRelation: "employee_departments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "budget_requests_version_id_fkey"
            columns: ["version_id"]
            isOneToOne: false
            referencedRelation: "budget_versions"
            referencedColumns: ["id"]
          },
        ]
      }
      budget_versions: {
        Row: {
          approved_at: string | null
          approved_by: string | null
          created_at: string
          created_by: string | null
          cycle_id: string
          id: string
          is_current: boolean
          label: string | null
          status: string
          version_no: number
        }
        Insert: {
          approved_at?: string | null
          approved_by?: string | null
          created_at?: string
          created_by?: string | null
          cycle_id: string
          id?: string
          is_current?: boolean
          label?: string | null
          status?: string
          version_no: number
        }
        Update: {
          approved_at?: string | null
          approved_by?: string | null
          created_at?: string
          created_by?: string | null
          cycle_id?: string
          id?: string
          is_current?: boolean
          label?: string | null
          status?: string
          version_no?: number
        }
        Relationships: [
          {
            foreignKeyName: "budget_versions_cycle_id_fkey"
            columns: ["cycle_id"]
            isOneToOne: false
            referencedRelation: "budget_cycles"
            referencedColumns: ["id"]
          },
        ]
      }
      calendar_attendees: {
        Row: {
          created_at: string
          display_name: string | null
          event_id: string
          id: string
          partner_id: string | null
          partner_model: string | null
          response: string
          user_id: string | null
        }
        Insert: {
          created_at?: string
          display_name?: string | null
          event_id: string
          id?: string
          partner_id?: string | null
          partner_model?: string | null
          response?: string
          user_id?: string | null
        }
        Update: {
          created_at?: string
          display_name?: string | null
          event_id?: string
          id?: string
          partner_id?: string | null
          partner_model?: string | null
          response?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "calendar_attendees_event_id_fkey"
            columns: ["event_id"]
            isOneToOne: false
            referencedRelation: "calendar_events"
            referencedColumns: ["id"]
          },
        ]
      }
      calendar_events: {
        Row: {
          activity_id: string | null
          all_day: boolean
          created_at: string
          description: string | null
          end_at: string
          id: string
          location: string | null
          organizer_id: string | null
          privacy: string
          recurrence: string | null
          res_id: string | null
          res_model: string | null
          start_at: string
          title: string
          updated_at: string
        }
        Insert: {
          activity_id?: string | null
          all_day?: boolean
          created_at?: string
          description?: string | null
          end_at: string
          id?: string
          location?: string | null
          organizer_id?: string | null
          privacy?: string
          recurrence?: string | null
          res_id?: string | null
          res_model?: string | null
          start_at: string
          title: string
          updated_at?: string
        }
        Update: {
          activity_id?: string | null
          all_day?: boolean
          created_at?: string
          description?: string | null
          end_at?: string
          id?: string
          location?: string | null
          organizer_id?: string | null
          privacy?: string
          recurrence?: string | null
          res_id?: string | null
          res_model?: string | null
          start_at?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "calendar_events_activity_id_fkey"
            columns: ["activity_id"]
            isOneToOne: true
            referencedRelation: "activities"
            referencedColumns: ["id"]
          },
        ]
      }
      calendar_reminder_deliveries: {
        Row: {
          delivered_at: string
          occurrence_start: string
          reminder_id: string
        }
        Insert: {
          delivered_at?: string
          occurrence_start: string
          reminder_id: string
        }
        Update: {
          delivered_at?: string
          occurrence_start?: string
          reminder_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "calendar_reminder_deliveries_reminder_id_fkey"
            columns: ["reminder_id"]
            isOneToOne: false
            referencedRelation: "calendar_reminders"
            referencedColumns: ["id"]
          },
        ]
      }
      calendar_reminders: {
        Row: {
          channel: string
          created_at: string
          event_id: string
          id: string
          minutes_before: number
          user_id: string
        }
        Insert: {
          channel?: string
          created_at?: string
          event_id: string
          id?: string
          minutes_before: number
          user_id?: string
        }
        Update: {
          channel?: string
          created_at?: string
          event_id?: string
          id?: string
          minutes_before?: number
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "calendar_reminders_event_id_fkey"
            columns: ["event_id"]
            isOneToOne: false
            referencedRelation: "calendar_events"
            referencedColumns: ["id"]
          },
        ]
      }
      cash_transfers: {
        Row: {
          amount: number
          amount_from: number | null
          amount_to: number | null
          azn_in: number | null
          cancel_journal_entry_id: string | null
          cancel_reason: string | null
          cancelled_at: string | null
          cancelled_by: string | null
          created_at: string
          created_by: string | null
          fee_amount: number
          fee_from: number | null
          fee_tx_id: string | null
          from_account_id: string
          from_currency: string | null
          id: string
          idempotency_key: string | null
          in_tx_id: string | null
          journal_entry_id: string | null
          notes: string | null
          out_tx_id: string | null
          status: string
          to_account_id: string
          to_currency: string | null
          transfer_date: string
          transfer_no: string
        }
        Insert: {
          amount: number
          amount_from?: number | null
          amount_to?: number | null
          azn_in?: number | null
          cancel_journal_entry_id?: string | null
          cancel_reason?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          created_at?: string
          created_by?: string | null
          fee_amount?: number
          fee_from?: number | null
          fee_tx_id?: string | null
          from_account_id: string
          from_currency?: string | null
          id?: string
          idempotency_key?: string | null
          in_tx_id?: string | null
          journal_entry_id?: string | null
          notes?: string | null
          out_tx_id?: string | null
          status?: string
          to_account_id: string
          to_currency?: string | null
          transfer_date: string
          transfer_no: string
        }
        Update: {
          amount?: number
          amount_from?: number | null
          amount_to?: number | null
          azn_in?: number | null
          cancel_journal_entry_id?: string | null
          cancel_reason?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          created_at?: string
          created_by?: string | null
          fee_amount?: number
          fee_from?: number | null
          fee_tx_id?: string | null
          from_account_id?: string
          from_currency?: string | null
          id?: string
          idempotency_key?: string | null
          in_tx_id?: string | null
          journal_entry_id?: string | null
          notes?: string | null
          out_tx_id?: string | null
          status?: string
          to_account_id?: string
          to_currency?: string | null
          transfer_date?: string
          transfer_no?: string
        }
        Relationships: [
          {
            foreignKeyName: "cash_transfers_from_account_id_fkey"
            columns: ["from_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cash_transfers_from_currency_fkey"
            columns: ["from_currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "cash_transfers_to_account_id_fkey"
            columns: ["to_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cash_transfers_to_currency_fkey"
            columns: ["to_currency"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
        ]
      }
      categories: {
        Row: {
          created_at: string | null
          id: string
          name: string
          parent_id: string | null
          slug: string | null
        }
        Insert: {
          created_at?: string | null
          id?: string
          name: string
          parent_id?: string | null
          slug?: string | null
        }
        Update: {
          created_at?: string | null
          id?: string
          name?: string
          parent_id?: string | null
          slug?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "categories_parent_id_fkey"
            columns: ["parent_id"]
            isOneToOne: false
            referencedRelation: "categories"
            referencedColumns: ["id"]
          },
        ]
      }
      chart_of_accounts: {
        Row: {
          account_type: string
          code: string
          created_at: string | null
          id: string
          is_active: boolean | null
          is_group: boolean
          is_system: boolean
          legacy_code: string | null
          name: string
          name_i18n: Json
          normal_side: string | null
          parent_id: string | null
          sort_order: number | null
          statement: string | null
        }
        Insert: {
          account_type: string
          code: string
          created_at?: string | null
          id?: string
          is_active?: boolean | null
          is_group?: boolean
          is_system?: boolean
          legacy_code?: string | null
          name: string
          name_i18n?: Json
          normal_side?: string | null
          parent_id?: string | null
          sort_order?: number | null
          statement?: string | null
        }
        Update: {
          account_type?: string
          code?: string
          created_at?: string | null
          id?: string
          is_active?: boolean | null
          is_group?: boolean
          is_system?: boolean
          legacy_code?: string | null
          name?: string
          name_i18n?: Json
          normal_side?: string | null
          parent_id?: string | null
          sort_order?: number | null
          statement?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "chart_of_accounts_parent_id_fkey"
            columns: ["parent_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "chart_of_accounts_parent_id_fkey"
            columns: ["parent_id"]
            isOneToOne: false
            referencedRelation: "gl_accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      coa_migration_balances_before: {
        Row: {
          code: string
          credit: number
          debit: number
          month: string
          run_id: string
        }
        Insert: {
          code: string
          credit?: number
          debit?: number
          month: string
          run_id: string
        }
        Update: {
          code?: string
          credit?: number
          debit?: number
          month?: string
          run_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "coa_migration_balances_before_run_id_fkey"
            columns: ["run_id"]
            isOneToOne: false
            referencedRelation: "coa_migration_runs"
            referencedColumns: ["id"]
          },
        ]
      }
      coa_migration_line_moves: {
        Row: {
          from_coa_id: string
          id: number
          line_id: string
          log_id: number | null
          run_id: string | null
          step: string
          to_coa_id: string
        }
        Insert: {
          from_coa_id: string
          id?: number
          line_id: string
          log_id?: number | null
          run_id?: string | null
          step: string
          to_coa_id: string
        }
        Update: {
          from_coa_id?: string
          id?: number
          line_id?: string
          log_id?: number | null
          run_id?: string | null
          step?: string
          to_coa_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "coa_migration_line_moves_log_id_fkey"
            columns: ["log_id"]
            isOneToOne: false
            referencedRelation: "coa_migration_log"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "coa_migration_line_moves_run_id_fkey"
            columns: ["run_id"]
            isOneToOne: false
            referencedRelation: "coa_migration_runs"
            referencedColumns: ["id"]
          },
        ]
      }
      coa_migration_log: {
        Row: {
          closed_period_lines: number
          created_at: string
          created_by: string | null
          detail: Json | null
          from_coa_id: string | null
          from_code: string | null
          id: number
          line_count: number
          run_id: string | null
          step: string
          to_coa_id: string | null
          to_code: string | null
        }
        Insert: {
          closed_period_lines?: number
          created_at?: string
          created_by?: string | null
          detail?: Json | null
          from_coa_id?: string | null
          from_code?: string | null
          id?: number
          line_count?: number
          run_id?: string | null
          step: string
          to_coa_id?: string | null
          to_code?: string | null
        }
        Update: {
          closed_period_lines?: number
          created_at?: string
          created_by?: string | null
          detail?: Json | null
          from_coa_id?: string | null
          from_code?: string | null
          id?: number
          line_count?: number
          run_id?: string | null
          step?: string
          to_coa_id?: string | null
          to_code?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "coa_migration_log_run_id_fkey"
            columns: ["run_id"]
            isOneToOne: false
            referencedRelation: "coa_migration_runs"
            referencedColumns: ["id"]
          },
        ]
      }
      coa_migration_map: {
        Row: {
          applied_at: string | null
          applied_by: string | null
          new_code: string
          new_name_az: string | null
          old_code: string
          reason: string | null
        }
        Insert: {
          applied_at?: string | null
          applied_by?: string | null
          new_code: string
          new_name_az?: string | null
          old_code: string
          reason?: string | null
        }
        Update: {
          applied_at?: string | null
          applied_by?: string | null
          new_code?: string
          new_name_az?: string | null
          old_code?: string
          reason?: string | null
        }
        Relationships: []
      }
      coa_migration_runs: {
        Row: {
          applied_by: string | null
          completed_at: string | null
          id: string
          reverted_at: string | null
          reverted_by: string | null
          started_at: string
        }
        Insert: {
          applied_by?: string | null
          completed_at?: string | null
          id?: string
          reverted_at?: string | null
          reverted_by?: string | null
          started_at?: string
        }
        Update: {
          applied_by?: string | null
          completed_at?: string | null
          id?: string
          reverted_at?: string | null
          reverted_by?: string | null
          started_at?: string
        }
        Relationships: []
      }
      coa_migration_snapshot: {
        Row: {
          credit_after: number
          credit_before: number
          debit_after: number
          debit_before: number
          diff: number | null
          month: string
          new_code: string
          old_codes: string[]
          run_id: string
        }
        Insert: {
          credit_after?: number
          credit_before?: number
          debit_after?: number
          debit_before?: number
          diff?: number | null
          month: string
          new_code: string
          old_codes?: string[]
          run_id: string
        }
        Update: {
          credit_after?: number
          credit_before?: number
          debit_after?: number
          debit_before?: number
          diff?: number | null
          month?: string
          new_code?: string
          old_codes?: string[]
          run_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "coa_migration_snapshot_run_id_fkey"
            columns: ["run_id"]
            isOneToOne: false
            referencedRelation: "coa_migration_runs"
            referencedColumns: ["id"]
          },
        ]
      }
      coa_migration_undo: {
        Row: {
          before: Json
          key: string
          kind: string
          run_id: string
        }
        Insert: {
          before: Json
          key: string
          kind: string
          run_id: string
        }
        Update: {
          before?: Json
          key?: string
          kind?: string
          run_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "coa_migration_undo_run_id_fkey"
            columns: ["run_id"]
            isOneToOne: false
            referencedRelation: "coa_migration_runs"
            referencedColumns: ["id"]
          },
        ]
      }
      coa_template_accounts: {
        Row: {
          account_type: string
          code: string
          is_group: boolean
          level: number
          name_i18n: Json
          normal_side: string | null
          parent_code: string | null
          statement: string | null
          template_code: string
        }
        Insert: {
          account_type: string
          code: string
          is_group?: boolean
          level: number
          name_i18n?: Json
          normal_side?: string | null
          parent_code?: string | null
          statement?: string | null
          template_code: string
        }
        Update: {
          account_type?: string
          code?: string
          is_group?: boolean
          level?: number
          name_i18n?: Json
          normal_side?: string | null
          parent_code?: string | null
          statement?: string | null
          template_code?: string
        }
        Relationships: [
          {
            foreignKeyName: "coa_template_accounts_template_code_fkey"
            columns: ["template_code"]
            isOneToOne: false
            referencedRelation: "coa_templates"
            referencedColumns: ["code"]
          },
        ]
      }
      coa_templates: {
        Row: {
          code: string
          country: string
          name: string
          source_url: string | null
          version: string | null
        }
        Insert: {
          code: string
          country: string
          name: string
          source_url?: string | null
          version?: string | null
        }
        Update: {
          code?: string
          country?: string
          name?: string
          source_url?: string | null
          version?: string | null
        }
        Relationships: []
      }
      commission_rules: {
        Row: {
          category_name: string
          commission_percentage: number | null
          commission_rate: number
          created_at: string | null
          id: string
          max_amount: number | null
          max_sales: number | null
          min_amount: number | null
          min_sales: number | null
        }
        Insert: {
          category_name: string
          commission_percentage?: number | null
          commission_rate: number
          created_at?: string | null
          id?: string
          max_amount?: number | null
          max_sales?: number | null
          min_amount?: number | null
          min_sales?: number | null
        }
        Update: {
          category_name?: string
          commission_percentage?: number | null
          commission_rate?: number
          created_at?: string | null
          id?: string
          max_amount?: number | null
          max_sales?: number | null
          min_amount?: number | null
          min_sales?: number | null
        }
        Relationships: []
      }
      company_profile: {
        Row: {
          address: string
          bank_name: string
          default_currency: string
          default_vat_rate: number
          director_name: string | null
          display_name: string
          email: string
          iban: string
          id: boolean
          legal_name: string
          logo_url: string
          phone: string
          seal_url: string
          updated_at: string
          updated_by: string | null
          voen: string
        }
        Insert: {
          address?: string
          bank_name?: string
          default_currency?: string
          default_vat_rate?: number
          director_name?: string | null
          display_name?: string
          email?: string
          iban?: string
          id?: boolean
          legal_name?: string
          logo_url?: string
          phone?: string
          seal_url?: string
          updated_at?: string
          updated_by?: string | null
          voen?: string
        }
        Update: {
          address?: string
          bank_name?: string
          default_currency?: string
          default_vat_rate?: number
          director_name?: string | null
          display_name?: string
          email?: string
          iban?: string
          id?: boolean
          legal_name?: string
          logo_url?: string
          phone?: string
          seal_url?: string
          updated_at?: string
          updated_by?: string | null
          voen?: string
        }
        Relationships: []
      }
      company_settings: {
        Row: {
          address: string | null
          bank_name: string | null
          company_name: string | null
          created_at: string | null
          currency: string | null
          email: string | null
          iban: string | null
          id: string
          phone: string | null
          purchase_price_includes_vat: boolean
          sales_price_includes_vat: boolean
          vat_gl_enabled: boolean
          vat_rate: number | null
          vat_unified_enabled: boolean
          voen: string | null
        }
        Insert: {
          address?: string | null
          bank_name?: string | null
          company_name?: string | null
          created_at?: string | null
          currency?: string | null
          email?: string | null
          iban?: string | null
          id?: string
          phone?: string | null
          purchase_price_includes_vat?: boolean
          sales_price_includes_vat?: boolean
          vat_gl_enabled?: boolean
          vat_rate?: number | null
          vat_unified_enabled?: boolean
          voen?: string | null
        }
        Update: {
          address?: string | null
          bank_name?: string | null
          company_name?: string | null
          created_at?: string | null
          currency?: string | null
          email?: string | null
          iban?: string | null
          id?: string
          phone?: string | null
          purchase_price_includes_vat?: boolean
          sales_price_includes_vat?: boolean
          vat_gl_enabled?: boolean
          vat_rate?: number | null
          vat_unified_enabled?: boolean
          voen?: string | null
        }
        Relationships: []
      }
      consignment_dispatches: {
        Row: {
          created_at: string
          created_by: string | null
          dispatch_date: string
          dispatch_no: string
          id: string
          items: Json
          notes: string | null
          partner_id: string
          party_id: string | null
          sales_rep_id: string | null
          sales_rep_name: string | null
          status: string
          warehouse_id: string | null
          warehouse_name: string | null
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          dispatch_date?: string
          dispatch_no: string
          id?: string
          items?: Json
          notes?: string | null
          partner_id: string
          party_id?: string | null
          sales_rep_id?: string | null
          sales_rep_name?: string | null
          status?: string
          warehouse_id?: string | null
          warehouse_name?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string | null
          dispatch_date?: string
          dispatch_no?: string
          id?: string
          items?: Json
          notes?: string | null
          partner_id?: string
          party_id?: string | null
          sales_rep_id?: string | null
          sales_rep_name?: string | null
          status?: string
          warehouse_id?: string | null
          warehouse_name?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "consignment_dispatches_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "consignment_partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "consignment_dispatches_party_id_party_fkey"
            columns: ["party_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "consignment_dispatches_sales_rep_id_fkey"
            columns: ["sales_rep_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "consignment_dispatches_warehouse_id_fkey"
            columns: ["warehouse_id"]
            isOneToOne: false
            referencedRelation: "warehouses"
            referencedColumns: ["id"]
          },
        ]
      }
      consignment_inventory: {
        Row: {
          category: string | null
          delivered_qty: number
          id: string
          last_dispatch_at: string | null
          partner_id: string
          party_id: string | null
          product_code: string | null
          product_id: string
          product_name: string
          remaining_qty: number
          returned_qty: number
          sold_qty: number
          unit: string
          unit_price: number
          updated_at: string
        }
        Insert: {
          category?: string | null
          delivered_qty?: number
          id?: string
          last_dispatch_at?: string | null
          partner_id: string
          party_id?: string | null
          product_code?: string | null
          product_id: string
          product_name: string
          remaining_qty?: number
          returned_qty?: number
          sold_qty?: number
          unit?: string
          unit_price?: number
          updated_at?: string
        }
        Update: {
          category?: string | null
          delivered_qty?: number
          id?: string
          last_dispatch_at?: string | null
          partner_id?: string
          party_id?: string | null
          product_code?: string | null
          product_id?: string
          product_name?: string
          remaining_qty?: number
          returned_qty?: number
          sold_qty?: number
          unit?: string
          unit_price?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "consignment_inventory_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "consignment_partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "consignment_inventory_party_id_party_fkey"
            columns: ["party_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "consignment_inventory_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "product_category_paths"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "consignment_inventory_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      consignment_items: {
        Row: {
          consignment_id: string | null
          id: string
          product_id: string | null
          remaining_qty: number | null
          returned_qty: number | null
          sent_qty: number | null
          sold_qty: number | null
          unit_price: number
        }
        Insert: {
          consignment_id?: string | null
          id?: string
          product_id?: string | null
          remaining_qty?: number | null
          returned_qty?: number | null
          sent_qty?: number | null
          sold_qty?: number | null
          unit_price: number
        }
        Update: {
          consignment_id?: string | null
          id?: string
          product_id?: string | null
          remaining_qty?: number | null
          returned_qty?: number | null
          sent_qty?: number | null
          sold_qty?: number | null
          unit_price?: number
        }
        Relationships: [
          {
            foreignKeyName: "consignment_items_consignment_id_fkey"
            columns: ["consignment_id"]
            isOneToOne: false
            referencedRelation: "consignments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "consignment_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "product_category_paths"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "consignment_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      consignment_monthly_reports: {
        Row: {
          created_at: string
          created_by: string | null
          id: string
          invoice_id: string | null
          notes: string | null
          partner_id: string
          party_id: string | null
          report_no: string
          report_period: string
          returned_items: Json
          sales_rep_id: string | null
          sales_rep_name: string | null
          sold_items: Json
          total_amount: number
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          id?: string
          invoice_id?: string | null
          notes?: string | null
          partner_id: string
          party_id?: string | null
          report_no: string
          report_period: string
          returned_items?: Json
          sales_rep_id?: string | null
          sales_rep_name?: string | null
          sold_items?: Json
          total_amount?: number
        }
        Update: {
          created_at?: string
          created_by?: string | null
          id?: string
          invoice_id?: string | null
          notes?: string | null
          partner_id?: string
          party_id?: string | null
          report_no?: string
          report_period?: string
          returned_items?: Json
          sales_rep_id?: string | null
          sales_rep_name?: string | null
          sold_items?: Json
          total_amount?: number
        }
        Relationships: [
          {
            foreignKeyName: "consignment_monthly_reports_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "sales"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "consignment_monthly_reports_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "consignment_partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "consignment_monthly_reports_party_id_party_fkey"
            columns: ["party_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "consignment_monthly_reports_sales_rep_id_fkey"
            columns: ["sales_rep_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
        ]
      }
      consignment_orders: {
        Row: {
          created_at: string | null
          customer_name: string
          id: string
          order_date: string | null
          seller_name: string | null
        }
        Insert: {
          created_at?: string | null
          customer_name: string
          id?: string
          order_date?: string | null
          seller_name?: string | null
        }
        Update: {
          created_at?: string | null
          customer_name?: string
          id?: string
          order_date?: string | null
          seller_name?: string | null
        }
        Relationships: []
      }
      consignment_partners: {
        Row: {
          address: string | null
          code: string
          company_name: string | null
          created_at: string
          customer_id: string | null
          id: string
          is_active: boolean
          name: string
          notes: string | null
          party_id: string | null
          phone: string | null
          voen: string | null
        }
        Insert: {
          address?: string | null
          code: string
          company_name?: string | null
          created_at?: string
          customer_id?: string | null
          id?: string
          is_active?: boolean
          name: string
          notes?: string | null
          party_id?: string | null
          phone?: string | null
          voen?: string | null
        }
        Update: {
          address?: string | null
          code?: string
          company_name?: string | null
          created_at?: string
          customer_id?: string | null
          id?: string
          is_active?: boolean
          name?: string
          notes?: string | null
          party_id?: string | null
          phone?: string | null
          voen?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "consignment_partners_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "consignment_partners_party_id_fkey"
            columns: ["party_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
        ]
      }
      consignment_returns: {
        Row: {
          created_at: string
          created_by: string | null
          id: string
          items: Json
          notes: string | null
          partner_id: string
          party_id: string | null
          return_date: string
          return_no: string
          warehouse_id: string | null
          warehouse_name: string | null
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          id?: string
          items?: Json
          notes?: string | null
          partner_id: string
          party_id?: string | null
          return_date?: string
          return_no: string
          warehouse_id?: string | null
          warehouse_name?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string | null
          id?: string
          items?: Json
          notes?: string | null
          partner_id?: string
          party_id?: string | null
          return_date?: string
          return_no?: string
          warehouse_id?: string | null
          warehouse_name?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "consignment_returns_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "consignment_partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "consignment_returns_party_id_party_fkey"
            columns: ["party_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "consignment_returns_warehouse_id_fkey"
            columns: ["warehouse_id"]
            isOneToOne: false
            referencedRelation: "warehouses"
            referencedColumns: ["id"]
          },
        ]
      }
      consignments: {
        Row: {
          code: string
          created_at: string | null
          customer_id: string | null
          id: string
          notes: string | null
          party_id: string | null
          status: string | null
        }
        Insert: {
          code: string
          created_at?: string | null
          customer_id?: string | null
          id?: string
          notes?: string | null
          party_id?: string | null
          status?: string | null
        }
        Update: {
          code?: string
          created_at?: string | null
          customer_id?: string | null
          id?: string
          notes?: string | null
          party_id?: string | null
          status?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "consignments_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "consignments_party_id_party_fkey"
            columns: ["party_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
        ]
      }
      contracts: {
        Row: {
          advance_percentage: number | null
          attachment_path: string | null
          contract_date: string | null
          contract_number: string
          counterparty_id: string | null
          created_at: string
          created_by: string | null
          currency: string
          end_date: string | null
          exchange_rate: number
          expiry_date: string | null
          id: string
          party_id: string
          party_name: string | null
          payment_stages: number | null
          payment_terms_notes: string | null
          status: string
          title: string
          total_amount: number | null
          total_fc: number | null
          type: string
          voen: string | null
        }
        Insert: {
          advance_percentage?: number | null
          attachment_path?: string | null
          contract_date?: string | null
          contract_number: string
          counterparty_id?: string | null
          created_at?: string
          created_by?: string | null
          currency?: string
          end_date?: string | null
          exchange_rate?: number
          expiry_date?: string | null
          id?: string
          party_id: string
          party_name?: string | null
          payment_stages?: number | null
          payment_terms_notes?: string | null
          status?: string
          title: string
          total_amount?: number | null
          total_fc?: number | null
          type: string
          voen?: string | null
        }
        Update: {
          advance_percentage?: number | null
          attachment_path?: string | null
          contract_date?: string | null
          contract_number?: string
          counterparty_id?: string | null
          created_at?: string
          created_by?: string | null
          currency?: string
          end_date?: string | null
          exchange_rate?: number
          expiry_date?: string | null
          id?: string
          party_id?: string
          party_name?: string | null
          payment_stages?: number | null
          payment_terms_notes?: string | null
          status?: string
          title?: string
          total_amount?: number | null
          total_fc?: number | null
          type?: string
          voen?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "contracts_counterparty_id_party_fkey"
            columns: ["counterparty_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
        ]
      }
      cost_center_assign_batches: {
        Row: {
          created_at: string
          created_by: string | null
          department_id: string | null
          document_count: number
          id: string
          line_count: number
          overwrite: boolean
          per_document: boolean
          project_id: string | null
          split_rule_id: string | null
          undone_at: string | null
          undone_by: string | null
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          department_id?: string | null
          document_count?: number
          id?: string
          line_count?: number
          overwrite?: boolean
          per_document?: boolean
          project_id?: string | null
          split_rule_id?: string | null
          undone_at?: string | null
          undone_by?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string | null
          department_id?: string | null
          document_count?: number
          id?: string
          line_count?: number
          overwrite?: boolean
          per_document?: boolean
          project_id?: string | null
          split_rule_id?: string | null
          undone_at?: string | null
          undone_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "cost_center_assign_batches_department_id_fkey"
            columns: ["department_id"]
            isOneToOne: false
            referencedRelation: "employee_departments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cost_center_assign_batches_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cost_center_assign_batches_split_rule_id_fkey"
            columns: ["split_rule_id"]
            isOneToOne: false
            referencedRelation: "cost_split_rules"
            referencedColumns: ["id"]
          },
        ]
      }
      cost_center_assign_log: {
        Row: {
          action: string
          batch_id: string
          changed_at: string
          changed_by: string | null
          document_id: string
          document_kind: string
          entry_id: string | null
          id: number
          inserted: boolean
          line_id: string | null
          new_credit: number | null
          new_debit: number | null
          new_department_id: string | null
          new_project_id: string | null
          new_split_rule_id: string | null
          old_credit: number | null
          old_debit: number | null
          old_department_id: string | null
          old_project_id: string | null
          old_split_rule_id: string | null
          target: string
        }
        Insert: {
          action: string
          batch_id: string
          changed_at?: string
          changed_by?: string | null
          document_id: string
          document_kind: string
          entry_id?: string | null
          id?: number
          inserted?: boolean
          line_id?: string | null
          new_credit?: number | null
          new_debit?: number | null
          new_department_id?: string | null
          new_project_id?: string | null
          new_split_rule_id?: string | null
          old_credit?: number | null
          old_debit?: number | null
          old_department_id?: string | null
          old_project_id?: string | null
          old_split_rule_id?: string | null
          target: string
        }
        Update: {
          action?: string
          batch_id?: string
          changed_at?: string
          changed_by?: string | null
          document_id?: string
          document_kind?: string
          entry_id?: string | null
          id?: number
          inserted?: boolean
          line_id?: string | null
          new_credit?: number | null
          new_debit?: number | null
          new_department_id?: string | null
          new_project_id?: string | null
          new_split_rule_id?: string | null
          old_credit?: number | null
          old_debit?: number | null
          old_department_id?: string | null
          old_project_id?: string | null
          old_split_rule_id?: string | null
          target?: string
        }
        Relationships: [
          {
            foreignKeyName: "cost_center_assign_log_batch_id_fkey"
            columns: ["batch_id"]
            isOneToOne: false
            referencedRelation: "cost_center_assign_batches"
            referencedColumns: ["id"]
          },
        ]
      }
      cost_split_rule_lines: {
        Row: {
          department_id: string
          id: string
          percent: number
          rule_id: string
        }
        Insert: {
          department_id: string
          id?: string
          percent: number
          rule_id: string
        }
        Update: {
          department_id?: string
          id?: string
          percent?: number
          rule_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "cost_split_rule_lines_department_id_fkey"
            columns: ["department_id"]
            isOneToOne: false
            referencedRelation: "employee_departments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cost_split_rule_lines_rule_id_fkey"
            columns: ["rule_id"]
            isOneToOne: false
            referencedRelation: "cost_split_rules"
            referencedColumns: ["id"]
          },
        ]
      }
      cost_split_rules: {
        Row: {
          created_at: string
          id: string
          is_active: boolean
          name: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          id?: string
          is_active?: boolean
          name: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          is_active?: boolean
          name?: string
          updated_at?: string
        }
        Relationships: []
      }
      crm_lost_reasons: {
        Row: {
          active: boolean
          code: string | null
          created_at: string
          id: string
          name: string | null
          sequence: number
        }
        Insert: {
          active?: boolean
          code?: string | null
          created_at?: string
          id?: string
          name?: string | null
          sequence?: number
        }
        Update: {
          active?: boolean
          code?: string | null
          created_at?: string
          id?: string
          name?: string | null
          sequence?: number
        }
        Relationships: []
      }
      crm_stages: {
        Row: {
          code: string
          color: string
          created_at: string
          folded: boolean
          id: string
          is_lost: boolean
          is_won: boolean
          name: string
          probability: number
          sequence: number
          team_id: string | null
        }
        Insert: {
          code: string
          color?: string
          created_at?: string
          folded?: boolean
          id?: string
          is_lost?: boolean
          is_won?: boolean
          name: string
          probability?: number
          sequence?: number
          team_id?: string | null
        }
        Update: {
          code?: string
          color?: string
          created_at?: string
          folded?: boolean
          id?: string
          is_lost?: boolean
          is_won?: boolean
          name?: string
          probability?: number
          sequence?: number
          team_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "crm_stages_team_id_fkey"
            columns: ["team_id"]
            isOneToOne: false
            referencedRelation: "crm_teams"
            referencedColumns: ["id"]
          },
        ]
      }
      crm_targets: {
        Row: {
          amount: number
          created_at: string
          id: string
          month: string
          team_id: string
          user_id: string | null
        }
        Insert: {
          amount: number
          created_at?: string
          id?: string
          month: string
          team_id: string
          user_id?: string | null
        }
        Update: {
          amount?: number
          created_at?: string
          id?: string
          month?: string
          team_id?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "crm_targets_team_id_fkey"
            columns: ["team_id"]
            isOneToOne: false
            referencedRelation: "crm_teams"
            referencedColumns: ["id"]
          },
        ]
      }
      crm_team_members: {
        Row: {
          created_at: string
          team_id: string
          user_id: string
        }
        Insert: {
          created_at?: string
          team_id: string
          user_id: string
        }
        Update: {
          created_at?: string
          team_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "crm_team_members_team_id_fkey"
            columns: ["team_id"]
            isOneToOne: false
            referencedRelation: "crm_teams"
            referencedColumns: ["id"]
          },
        ]
      }
      crm_teams: {
        Row: {
          active: boolean
          code: string | null
          created_at: string
          id: string
          leader_id: string | null
          name: string | null
          sequence: number
          updated_at: string
        }
        Insert: {
          active?: boolean
          code?: string | null
          created_at?: string
          id?: string
          leader_id?: string | null
          name?: string | null
          sequence?: number
          updated_at?: string
        }
        Update: {
          active?: boolean
          code?: string | null
          created_at?: string
          id?: string
          leader_id?: string | null
          name?: string | null
          sequence?: number
          updated_at?: string
        }
        Relationships: []
      }
      currencies: {
        Row: {
          code: string
          is_active: boolean
          name: string
          symbol: string | null
        }
        Insert: {
          code: string
          is_active?: boolean
          name: string
          symbol?: string | null
        }
        Update: {
          code?: string
          is_active?: boolean
          name?: string
          symbol?: string | null
        }
        Relationships: []
      }
      currency_revaluation_lines: {
        Row: {
          account_id: string
          azn_after: number
          azn_before: number
          balance_fc: number
          cancelled: boolean
          currency_code: string
          difference: number
          id: string
          rate: number | null
          reval_date: string
          revaluation_id: string
        }
        Insert: {
          account_id: string
          azn_after: number
          azn_before: number
          balance_fc: number
          cancelled?: boolean
          currency_code: string
          difference: number
          id?: string
          rate?: number | null
          reval_date: string
          revaluation_id: string
        }
        Update: {
          account_id?: string
          azn_after?: number
          azn_before?: number
          balance_fc?: number
          cancelled?: boolean
          currency_code?: string
          difference?: number
          id?: string
          rate?: number | null
          reval_date?: string
          revaluation_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "currency_revaluation_lines_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "currency_revaluation_lines_currency_code_fkey"
            columns: ["currency_code"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "currency_revaluation_lines_revaluation_id_fkey"
            columns: ["revaluation_id"]
            isOneToOne: false
            referencedRelation: "currency_revaluations"
            referencedColumns: ["id"]
          },
        ]
      }
      currency_revaluations: {
        Row: {
          cancel_journal_entry_id: string | null
          cancel_reason: string | null
          cancelled_at: string | null
          cancelled_by: string | null
          created_at: string
          created_by: string | null
          id: string
          journal_entry_id: string | null
          reval_date: string
          status: string
          total_gain: number
          total_loss: number
        }
        Insert: {
          cancel_journal_entry_id?: string | null
          cancel_reason?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          journal_entry_id?: string | null
          reval_date: string
          status?: string
          total_gain?: number
          total_loss?: number
        }
        Update: {
          cancel_journal_entry_id?: string | null
          cancel_reason?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          journal_entry_id?: string | null
          reval_date?: string
          status?: string
          total_gain?: number
          total_loss?: number
        }
        Relationships: [
          {
            foreignKeyName: "currency_revaluations_cancel_journal_entry_id_fkey"
            columns: ["cancel_journal_entry_id"]
            isOneToOne: false
            referencedRelation: "gl_orphaned_document_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "currency_revaluations_cancel_journal_entry_id_fkey"
            columns: ["cancel_journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "currency_revaluations_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "gl_orphaned_document_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "currency_revaluations_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      customers: {
        Row: {
          address: string | null
          balance: number | null
          code: string | null
          company_name: string | null
          created_at: string | null
          custom_fields: Json
          default_price_tier: string
          director_name: string | null
          entity_type: string | null
          full_name: string
          id: string
          name: string | null
          opening_balance: number
          phone: string | null
          voen: string | null
        }
        Insert: {
          address?: string | null
          balance?: number | null
          code?: string | null
          company_name?: string | null
          created_at?: string | null
          custom_fields?: Json
          default_price_tier?: string
          director_name?: string | null
          entity_type?: string | null
          full_name: string
          id?: string
          name?: string | null
          opening_balance?: number
          phone?: string | null
          voen?: string | null
        }
        Update: {
          address?: string | null
          balance?: number | null
          code?: string | null
          company_name?: string | null
          created_at?: string | null
          custom_fields?: Json
          default_price_tier?: string
          director_name?: string | null
          entity_type?: string | null
          full_name?: string
          id?: string
          name?: string | null
          opening_balance?: number
          phone?: string | null
          voen?: string | null
        }
        Relationships: []
      }
      deals: {
        Row: {
          assigned_to: string | null
          client_id: string | null
          company_name: string | null
          contact_name: string | null
          converted_at: string | null
          created_at: string
          email: string | null
          expected_close: string | null
          expected_value: number
          id: string
          lost_at: string | null
          lost_note: string | null
          lost_reason_id: string | null
          medium: string | null
          notes: string | null
          party_id: string | null
          phone: string | null
          priority: number
          probability: number | null
          production_order_id: string | null
          sequence: number
          source: string | null
          stage: string
          stage_id: string | null
          tags: string[]
          team_id: string | null
          title: string
          type: string
          updated_at: string
          won_at: string | null
        }
        Insert: {
          assigned_to?: string | null
          client_id?: string | null
          company_name?: string | null
          contact_name?: string | null
          converted_at?: string | null
          created_at?: string
          email?: string | null
          expected_close?: string | null
          expected_value?: number
          id?: string
          lost_at?: string | null
          lost_note?: string | null
          lost_reason_id?: string | null
          medium?: string | null
          notes?: string | null
          party_id?: string | null
          phone?: string | null
          priority?: number
          probability?: number | null
          production_order_id?: string | null
          sequence?: number
          source?: string | null
          stage?: string
          stage_id?: string | null
          tags?: string[]
          team_id?: string | null
          title: string
          type?: string
          updated_at?: string
          won_at?: string | null
        }
        Update: {
          assigned_to?: string | null
          client_id?: string | null
          company_name?: string | null
          contact_name?: string | null
          converted_at?: string | null
          created_at?: string
          email?: string | null
          expected_close?: string | null
          expected_value?: number
          id?: string
          lost_at?: string | null
          lost_note?: string | null
          lost_reason_id?: string | null
          medium?: string | null
          notes?: string | null
          party_id?: string | null
          phone?: string | null
          priority?: number
          probability?: number | null
          production_order_id?: string | null
          sequence?: number
          source?: string | null
          stage?: string
          stage_id?: string | null
          tags?: string[]
          team_id?: string | null
          title?: string
          type?: string
          updated_at?: string
          won_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "deals_assigned_to_fkey"
            columns: ["assigned_to"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "deals_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "deals_lost_reason_id_fkey"
            columns: ["lost_reason_id"]
            isOneToOne: false
            referencedRelation: "crm_lost_reasons"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "deals_party_id_party_fkey"
            columns: ["party_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "deals_production_order_id_fkey"
            columns: ["production_order_id"]
            isOneToOne: false
            referencedRelation: "production_orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "deals_stage_id_fkey"
            columns: ["stage_id"]
            isOneToOne: false
            referencedRelation: "crm_stages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "deals_team_id_fkey"
            columns: ["team_id"]
            isOneToOne: false
            referencedRelation: "crm_teams"
            referencedColumns: ["id"]
          },
        ]
      }
      document_date_changes: {
        Row: {
          changed_at: string
          changed_by: string | null
          changed_by_name: string | null
          document_id: string
          document_label: string | null
          document_type: string
          id: string
          moved_rows: Json
          new_date: string
          old_date: string
          options: Json
          reason: string
          warnings_acknowledged: Json
        }
        Insert: {
          changed_at?: string
          changed_by?: string | null
          changed_by_name?: string | null
          document_id: string
          document_label?: string | null
          document_type: string
          id?: string
          moved_rows?: Json
          new_date: string
          old_date: string
          options?: Json
          reason: string
          warnings_acknowledged?: Json
        }
        Update: {
          changed_at?: string
          changed_by?: string | null
          changed_by_name?: string | null
          document_id?: string
          document_label?: string | null
          document_type?: string
          id?: string
          moved_rows?: Json
          new_date?: string
          old_date?: string
          options?: Json
          reason?: string
          warnings_acknowledged?: Json
        }
        Relationships: []
      }
      document_expenses: {
        Row: {
          account_id: string | null
          amount: number
          created_at: string | null
          document_id: string
          document_type: string
          id: string
          title: string
          transaction_id: string | null
        }
        Insert: {
          account_id?: string | null
          amount: number
          created_at?: string | null
          document_id: string
          document_type: string
          id?: string
          title: string
          transaction_id?: string | null
        }
        Update: {
          account_id?: string | null
          amount?: number
          created_at?: string | null
          document_id?: string
          document_type?: string
          id?: string
          title?: string
          transaction_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "document_expenses_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "document_expenses_transaction_id_fkey"
            columns: ["transaction_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id"]
          },
        ]
      }
      document_folder_access: {
        Row: {
          can_write: boolean
          created_at: string
          folder_id: string
          id: string
          role_id: string | null
          user_id: string | null
        }
        Insert: {
          can_write?: boolean
          created_at?: string
          folder_id: string
          id?: string
          role_id?: string | null
          user_id?: string | null
        }
        Update: {
          can_write?: boolean
          created_at?: string
          folder_id?: string
          id?: string
          role_id?: string | null
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "document_folder_access_folder_id_fkey"
            columns: ["folder_id"]
            isOneToOne: false
            referencedRelation: "document_folders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "document_folder_access_role_id_fkey"
            columns: ["role_id"]
            isOneToOne: false
            referencedRelation: "roles"
            referencedColumns: ["id"]
          },
        ]
      }
      document_folders: {
        Row: {
          created_at: string
          created_by: string | null
          id: string
          name: string | null
          parent_id: string | null
          sequence: number
          system_code: string | null
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          id?: string
          name?: string | null
          parent_id?: string | null
          sequence?: number
          system_code?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string | null
          id?: string
          name?: string | null
          parent_id?: string | null
          sequence?: number
          system_code?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "document_folders_parent_id_fkey"
            columns: ["parent_id"]
            isOneToOne: false
            referencedRelation: "document_folders"
            referencedColumns: ["id"]
          },
        ]
      }
      document_number_counters: {
        Row: {
          doc_type: string
          last_no: number
          year: number
        }
        Insert: {
          doc_type: string
          last_no?: number
          year: number
        }
        Update: {
          doc_type?: string
          last_no?: number
          year?: number
        }
        Relationships: []
      }
      document_requests: {
        Row: {
          created_at: string
          created_by: string | null
          document_id: string | null
          done_at: string | null
          due_date: string | null
          folder_id: string
          id: string
          note: string | null
          partner_id: string | null
          partner_model: string | null
          partner_name: string | null
          requested_user_id: string | null
          status: string
          title: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          document_id?: string | null
          done_at?: string | null
          due_date?: string | null
          folder_id: string
          id?: string
          note?: string | null
          partner_id?: string | null
          partner_model?: string | null
          partner_name?: string | null
          requested_user_id?: string | null
          status?: string
          title: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          document_id?: string | null
          done_at?: string | null
          due_date?: string | null
          folder_id?: string
          id?: string
          note?: string | null
          partner_id?: string | null
          partner_model?: string | null
          partner_name?: string | null
          requested_user_id?: string | null
          status?: string
          title?: string
        }
        Relationships: [
          {
            foreignKeyName: "document_requests_document_id_fkey"
            columns: ["document_id"]
            isOneToOne: false
            referencedRelation: "documents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "document_requests_folder_id_fkey"
            columns: ["folder_id"]
            isOneToOne: false
            referencedRelation: "document_folders"
            referencedColumns: ["id"]
          },
        ]
      }
      documents: {
        Row: {
          created_at: string
          folder_id: string
          id: string
          mime_type: string | null
          name: string
          owner_id: string | null
          res_id: string | null
          res_model: string | null
          size_bytes: number | null
          storage_path: string
          tags: string[]
          updated_at: string
        }
        Insert: {
          created_at?: string
          folder_id: string
          id?: string
          mime_type?: string | null
          name: string
          owner_id?: string | null
          res_id?: string | null
          res_model?: string | null
          size_bytes?: number | null
          storage_path: string
          tags?: string[]
          updated_at?: string
        }
        Update: {
          created_at?: string
          folder_id?: string
          id?: string
          mime_type?: string | null
          name?: string
          owner_id?: string | null
          res_id?: string | null
          res_model?: string | null
          size_bytes?: number | null
          storage_path?: string
          tags?: string[]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "documents_folder_id_fkey"
            columns: ["folder_id"]
            isOneToOne: false
            referencedRelation: "document_folders"
            referencedColumns: ["id"]
          },
        ]
      }
      employee_advances: {
        Row: {
          account_id: string | null
          amount: number
          created_at: string
          description: string | null
          employee_id: string
          id: string
          request_date: string
          status: string
          transaction_id: string | null
          updated_at: string
        }
        Insert: {
          account_id?: string | null
          amount: number
          created_at?: string
          description?: string | null
          employee_id: string
          id?: string
          request_date?: string
          status?: string
          transaction_id?: string | null
          updated_at?: string
        }
        Update: {
          account_id?: string | null
          amount?: number
          created_at?: string
          description?: string | null
          employee_id?: string
          id?: string
          request_date?: string
          status?: string
          transaction_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "employee_advances_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employee_advances_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employee_advances_transaction_id_fkey"
            columns: ["transaction_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id"]
          },
        ]
      }
      employee_commission_rules: {
        Row: {
          category_name: string
          commission_rate: number
          created_at: string
          employee_id: string
          id: string
        }
        Insert: {
          category_name: string
          commission_rate?: number
          created_at?: string
          employee_id: string
          id?: string
        }
        Update: {
          category_name?: string
          commission_rate?: number
          created_at?: string
          employee_id?: string
          id?: string
        }
        Relationships: [
          {
            foreignKeyName: "employee_commission_rules_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
        ]
      }
      employee_departments: {
        Row: {
          closed_on: string | null
          code: string
          created_at: string
          default_warehouse_id: string | null
          id: string
          is_active: boolean
          name: string
          parent_id: string | null
          sort_order: number
          updated_at: string
        }
        Insert: {
          closed_on?: string | null
          code: string
          created_at?: string
          default_warehouse_id?: string | null
          id?: string
          is_active?: boolean
          name: string
          parent_id?: string | null
          sort_order?: number
          updated_at?: string
        }
        Update: {
          closed_on?: string | null
          code?: string
          created_at?: string
          default_warehouse_id?: string | null
          id?: string
          is_active?: boolean
          name?: string
          parent_id?: string | null
          sort_order?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "employee_departments_default_warehouse_id_fkey"
            columns: ["default_warehouse_id"]
            isOneToOne: false
            referencedRelation: "warehouses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employee_departments_parent_id_fkey"
            columns: ["parent_id"]
            isOneToOne: false
            referencedRelation: "employee_departments"
            referencedColumns: ["id"]
          },
        ]
      }
      employee_leaves: {
        Row: {
          created_at: string
          days_count: number
          employee_id: string
          end_date: string
          id: string
          leave_type: string
          notes: string | null
          start_date: string
          status: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          days_count: number
          employee_id: string
          end_date: string
          id?: string
          leave_type?: string
          notes?: string | null
          start_date: string
          status?: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          days_count?: number
          employee_id?: string
          end_date?: string
          id?: string
          leave_type?: string
          notes?: string | null
          start_date?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "employee_leaves_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
        ]
      }
      employees: {
        Row: {
          bank_name: string | null
          base_salary: number | null
          code: string
          contract_end_date: string | null
          created_at: string | null
          default_commission: number | null
          department: string | null
          department_id: string | null
          documents_json: Json
          emergency_phone: string | null
          employee_code: string | null
          fin_code: string | null
          full_name: string
          hire_date: string | null
          iban: string | null
          id: string
          phone: string | null
          position: string | null
          position_id: string | null
          role: string | null
          salary: number | null
          status: string | null
        }
        Insert: {
          bank_name?: string | null
          base_salary?: number | null
          code: string
          contract_end_date?: string | null
          created_at?: string | null
          default_commission?: number | null
          department?: string | null
          department_id?: string | null
          documents_json?: Json
          emergency_phone?: string | null
          employee_code?: string | null
          fin_code?: string | null
          full_name: string
          hire_date?: string | null
          iban?: string | null
          id?: string
          phone?: string | null
          position?: string | null
          position_id?: string | null
          role?: string | null
          salary?: number | null
          status?: string | null
        }
        Update: {
          bank_name?: string | null
          base_salary?: number | null
          code?: string
          contract_end_date?: string | null
          created_at?: string | null
          default_commission?: number | null
          department?: string | null
          department_id?: string | null
          documents_json?: Json
          emergency_phone?: string | null
          employee_code?: string | null
          fin_code?: string | null
          full_name?: string
          hire_date?: string | null
          iban?: string | null
          id?: string
          phone?: string | null
          position?: string | null
          position_id?: string | null
          role?: string | null
          salary?: number | null
          status?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "employees_department_id_fkey"
            columns: ["department_id"]
            isOneToOne: false
            referencedRelation: "employee_departments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employees_position_id_fkey"
            columns: ["position_id"]
            isOneToOne: false
            referencedRelation: "org_positions"
            referencedColumns: ["id"]
          },
        ]
      }
      erp_events: {
        Row: {
          created_at: string
          event_type: string
          id: string
          idempotency_key: string | null
          journal_entry_id: string | null
          payload: Json
          result: Json | null
          source_id: string | null
          source_table: string | null
        }
        Insert: {
          created_at?: string
          event_type: string
          id?: string
          idempotency_key?: string | null
          journal_entry_id?: string | null
          payload?: Json
          result?: Json | null
          source_id?: string | null
          source_table?: string | null
        }
        Update: {
          created_at?: string
          event_type?: string
          id?: string
          idempotency_key?: string | null
          journal_entry_id?: string | null
          payload?: Json
          result?: Json | null
          source_id?: string | null
          source_table?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "erp_events_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "gl_orphaned_document_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "erp_events_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      exchange_rates: {
        Row: {
          created_at: string
          created_by: string | null
          currency_code: string
          id: string
          rate_date: string
          rate_to_azn: number
          source: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          currency_code: string
          id?: string
          rate_date: string
          rate_to_azn: number
          source: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          currency_code?: string
          id?: string
          rate_date?: string
          rate_to_azn?: number
          source?: string
        }
        Relationships: [
          {
            foreignKeyName: "exchange_rates_currency_code_fkey"
            columns: ["currency_code"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
        ]
      }
      expense_attachments: {
        Row: {
          created_at: string
          created_by: string | null
          expense_id: string
          file_name: string
          id: string
          mime_type: string | null
          size_bytes: number | null
          storage_path: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          expense_id: string
          file_name: string
          id?: string
          mime_type?: string | null
          size_bytes?: number | null
          storage_path: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          expense_id?: string
          file_name?: string
          id?: string
          mime_type?: string | null
          size_bytes?: number | null
          storage_path?: string
        }
        Relationships: [
          {
            foreignKeyName: "expense_attachments_expense_id_fkey"
            columns: ["expense_id"]
            isOneToOne: false
            referencedRelation: "expenses"
            referencedColumns: ["id"]
          },
        ]
      }
      expense_categories: {
        Row: {
          created_at: string
          id: string
          is_active: boolean
          name: string
        }
        Insert: {
          created_at?: string
          id?: string
          is_active?: boolean
          name: string
        }
        Update: {
          created_at?: string
          id?: string
          is_active?: boolean
          name?: string
        }
        Relationships: []
      }
      expenses: {
        Row: {
          account_id: string | null
          amount: number
          approved_at: string | null
          approved_by: string | null
          cancel_reason: string | null
          cancelled_at: string | null
          cancelled_by: string | null
          category: string
          category_id: string | null
          code: string
          created_at: string | null
          created_by: string | null
          currency: string
          department_id: string | null
          description: string | null
          employee_id: string | null
          exchange_rate: number
          expense_date: string
          id: string
          journal_entry_id: string | null
          net_amount: number | null
          notes: string | null
          party_id: string | null
          payee: string | null
          payment_mode: string
          payment_rate: number | null
          posted_at: string | null
          posted_by: string | null
          production_order_id: string | null
          project_id: string | null
          reference_no: string | null
          reimbursed_at: string | null
          reimbursed_by: string | null
          reimbursement_journal_id: string | null
          rejected_at: string | null
          rejected_by: string | null
          rejected_reason: string | null
          split_rule_id: string | null
          status: string
          submitted_at: string | null
          submitted_by: string | null
          supplier_id: string | null
          total_fc: number | null
          transaction_id: string | null
          updated_at: string
          vat_account_id: string | null
          vat_amount: number
          vat_rate: number
          vat_transaction_id: string | null
        }
        Insert: {
          account_id?: string | null
          amount: number
          approved_at?: string | null
          approved_by?: string | null
          cancel_reason?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          category: string
          category_id?: string | null
          code: string
          created_at?: string | null
          created_by?: string | null
          currency?: string
          department_id?: string | null
          description?: string | null
          employee_id?: string | null
          exchange_rate?: number
          expense_date?: string
          id?: string
          journal_entry_id?: string | null
          net_amount?: number | null
          notes?: string | null
          party_id?: string | null
          payee?: string | null
          payment_mode?: string
          payment_rate?: number | null
          posted_at?: string | null
          posted_by?: string | null
          production_order_id?: string | null
          project_id?: string | null
          reference_no?: string | null
          reimbursed_at?: string | null
          reimbursed_by?: string | null
          reimbursement_journal_id?: string | null
          rejected_at?: string | null
          rejected_by?: string | null
          rejected_reason?: string | null
          split_rule_id?: string | null
          status?: string
          submitted_at?: string | null
          submitted_by?: string | null
          supplier_id?: string | null
          total_fc?: number | null
          transaction_id?: string | null
          updated_at?: string
          vat_account_id?: string | null
          vat_amount?: number
          vat_rate?: number
          vat_transaction_id?: string | null
        }
        Update: {
          account_id?: string | null
          amount?: number
          approved_at?: string | null
          approved_by?: string | null
          cancel_reason?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          category?: string
          category_id?: string | null
          code?: string
          created_at?: string | null
          created_by?: string | null
          currency?: string
          department_id?: string | null
          description?: string | null
          employee_id?: string | null
          exchange_rate?: number
          expense_date?: string
          id?: string
          journal_entry_id?: string | null
          net_amount?: number | null
          notes?: string | null
          party_id?: string | null
          payee?: string | null
          payment_mode?: string
          payment_rate?: number | null
          posted_at?: string | null
          posted_by?: string | null
          production_order_id?: string | null
          project_id?: string | null
          reference_no?: string | null
          reimbursed_at?: string | null
          reimbursed_by?: string | null
          reimbursement_journal_id?: string | null
          rejected_at?: string | null
          rejected_by?: string | null
          rejected_reason?: string | null
          split_rule_id?: string | null
          status?: string
          submitted_at?: string | null
          submitted_by?: string | null
          supplier_id?: string | null
          total_fc?: number | null
          transaction_id?: string | null
          updated_at?: string
          vat_account_id?: string | null
          vat_amount?: number
          vat_rate?: number
          vat_transaction_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "expenses_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expenses_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "financial_categories"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expenses_department_id_fkey"
            columns: ["department_id"]
            isOneToOne: false
            referencedRelation: "employee_departments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expenses_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expenses_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "gl_orphaned_document_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expenses_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expenses_party_id_party_fkey"
            columns: ["party_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expenses_production_order_id_fkey"
            columns: ["production_order_id"]
            isOneToOne: false
            referencedRelation: "production_orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expenses_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expenses_reimbursement_journal_id_fkey"
            columns: ["reimbursement_journal_id"]
            isOneToOne: false
            referencedRelation: "gl_orphaned_document_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expenses_reimbursement_journal_id_fkey"
            columns: ["reimbursement_journal_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expenses_split_rule_id_fkey"
            columns: ["split_rule_id"]
            isOneToOne: false
            referencedRelation: "cost_split_rules"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expenses_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expenses_transaction_id_fkey"
            columns: ["transaction_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expenses_vat_account_id_fkey"
            columns: ["vat_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expenses_vat_transaction_id_fkey"
            columns: ["vat_transaction_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id"]
          },
        ]
      }
      financial_categories: {
        Row: {
          coa_id: string | null
          created_at: string
          id: string
          is_active: boolean
          name: string
          parent_id: string | null
          type: string
        }
        Insert: {
          coa_id?: string | null
          created_at?: string
          id?: string
          is_active?: boolean
          name: string
          parent_id?: string | null
          type: string
        }
        Update: {
          coa_id?: string | null
          created_at?: string
          id?: string
          is_active?: boolean
          name?: string
          parent_id?: string | null
          type?: string
        }
        Relationships: [
          {
            foreignKeyName: "financial_categories_coa_id_fkey"
            columns: ["coa_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "financial_categories_coa_id_fkey"
            columns: ["coa_id"]
            isOneToOne: false
            referencedRelation: "gl_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "financial_categories_parent_id_fkey"
            columns: ["parent_id"]
            isOneToOne: false
            referencedRelation: "financial_categories"
            referencedColumns: ["id"]
          },
        ]
      }
      gl_account_roles: {
        Row: {
          coa_id: string
          description: string | null
          role_key: string
          updated_at: string | null
          updated_by: string | null
        }
        Insert: {
          coa_id: string
          description?: string | null
          role_key: string
          updated_at?: string | null
          updated_by?: string | null
        }
        Update: {
          coa_id?: string
          description?: string | null
          role_key?: string
          updated_at?: string | null
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "gl_account_roles_coa_id_fkey"
            columns: ["coa_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "gl_account_roles_coa_id_fkey"
            columns: ["coa_id"]
            isOneToOne: false
            referencedRelation: "gl_accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      guard_admin_state: {
        Row: {
          findings_seen_at: string | null
          reports_seen_at: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          findings_seen_at?: string | null
          reports_seen_at?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          findings_seen_at?: string | null
          reports_seen_at?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      guard_agent_memory: {
        Row: {
          body: string
          created_at: string
          created_by: string | null
          entity_id: string | null
          entity_type: string | null
          id: string
          kind: string
          source: string
          source_ref: string | null
          subject: string
          updated_at: string
        }
        Insert: {
          body: string
          created_at?: string
          created_by?: string | null
          entity_id?: string | null
          entity_type?: string | null
          id?: string
          kind?: string
          source?: string
          source_ref?: string | null
          subject: string
          updated_at?: string
        }
        Update: {
          body?: string
          created_at?: string
          created_by?: string | null
          entity_id?: string | null
          entity_type?: string | null
          id?: string
          kind?: string
          source?: string
          source_ref?: string | null
          subject?: string
          updated_at?: string
        }
        Relationships: []
      }
      guard_ai_usage: {
        Row: {
          at: string
          cache_read_tokens: number
          cache_write_tokens: number
          conversation_id: string | null
          cost_usd: number | null
          id: string
          input_tokens: number
          kind: string
          model: string | null
          output_tokens: number
          report_id: string | null
          status: string
          tier: string | null
          tool_calls: number
          user_id: string | null
        }
        Insert: {
          at?: string
          cache_read_tokens?: number
          cache_write_tokens?: number
          conversation_id?: string | null
          cost_usd?: number | null
          id?: string
          input_tokens?: number
          kind: string
          model?: string | null
          output_tokens?: number
          report_id?: string | null
          status?: string
          tier?: string | null
          tool_calls?: number
          user_id?: string | null
        }
        Update: {
          at?: string
          cache_read_tokens?: number
          cache_write_tokens?: number
          conversation_id?: string | null
          cost_usd?: number | null
          id?: string
          input_tokens?: number
          kind?: string
          model?: string | null
          output_tokens?: number
          report_id?: string | null
          status?: string
          tier?: string | null
          tool_calls?: number
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "guard_ai_usage_report_id_fkey"
            columns: ["report_id"]
            isOneToOne: false
            referencedRelation: "guard_reports"
            referencedColumns: ["id"]
          },
        ]
      }
      guard_finding_events: {
        Row: {
          actor: string | null
          created_at: string
          finding_id: string
          from_status: string | null
          id: string
          note: string | null
          run_id: string | null
          to_status: string
        }
        Insert: {
          actor?: string | null
          created_at?: string
          finding_id: string
          from_status?: string | null
          id?: string
          note?: string | null
          run_id?: string | null
          to_status: string
        }
        Update: {
          actor?: string | null
          created_at?: string
          finding_id?: string
          from_status?: string | null
          id?: string
          note?: string | null
          run_id?: string | null
          to_status?: string
        }
        Relationships: [
          {
            foreignKeyName: "guard_finding_events_finding_id_fkey"
            columns: ["finding_id"]
            isOneToOne: false
            referencedRelation: "guard_findings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "guard_finding_events_run_id_fkey"
            columns: ["run_id"]
            isOneToOne: false
            referencedRelation: "guard_runs"
            referencedColumns: ["id"]
          },
        ]
      }
      guard_findings: {
        Row: {
          agent_suggestion: Json | null
          amount: number | null
          details: Json
          details_hash: string | null
          doc_date: string | null
          doc_no: string | null
          entity_id: string | null
          entity_type: string | null
          fingerprint: string
          first_seen_at: string
          first_seen_run: string | null
          id: string
          last_seen_at: string
          last_seen_run: string | null
          note: string | null
          partner_id: string | null
          partner_type: string | null
          resolved_at: string | null
          resolved_by: string | null
          rule_code: string
          severity: string
          status: string
        }
        Insert: {
          agent_suggestion?: Json | null
          amount?: number | null
          details?: Json
          details_hash?: string | null
          doc_date?: string | null
          doc_no?: string | null
          entity_id?: string | null
          entity_type?: string | null
          fingerprint: string
          first_seen_at?: string
          first_seen_run?: string | null
          id?: string
          last_seen_at?: string
          last_seen_run?: string | null
          note?: string | null
          partner_id?: string | null
          partner_type?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          rule_code: string
          severity: string
          status?: string
        }
        Update: {
          agent_suggestion?: Json | null
          amount?: number | null
          details?: Json
          details_hash?: string | null
          doc_date?: string | null
          doc_no?: string | null
          entity_id?: string | null
          entity_type?: string | null
          fingerprint?: string
          first_seen_at?: string
          first_seen_run?: string | null
          id?: string
          last_seen_at?: string
          last_seen_run?: string | null
          note?: string | null
          partner_id?: string | null
          partner_type?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          rule_code?: string
          severity?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "guard_findings_first_seen_run_fkey"
            columns: ["first_seen_run"]
            isOneToOne: false
            referencedRelation: "guard_runs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "guard_findings_last_seen_run_fkey"
            columns: ["last_seen_run"]
            isOneToOne: false
            referencedRelation: "guard_runs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "guard_findings_rule_code_fkey"
            columns: ["rule_code"]
            isOneToOne: false
            referencedRelation: "guard_rules"
            referencedColumns: ["code"]
          },
        ]
      }
      guard_reports: {
        Row: {
          body: string
          cost_usd: number | null
          created_at: string
          created_by: string | null
          created_by_type: string
          id: string
          kind: string
          model: string | null
          period_end: string | null
          period_start: string | null
          summary: Json
          title: string
          tokens_in: number | null
          tokens_out: number | null
        }
        Insert: {
          body?: string
          cost_usd?: number | null
          created_at?: string
          created_by?: string | null
          created_by_type?: string
          id?: string
          kind: string
          model?: string | null
          period_end?: string | null
          period_start?: string | null
          summary?: Json
          title: string
          tokens_in?: number | null
          tokens_out?: number | null
        }
        Update: {
          body?: string
          cost_usd?: number | null
          created_at?: string
          created_by?: string | null
          created_by_type?: string
          id?: string
          kind?: string
          model?: string | null
          period_end?: string | null
          period_start?: string | null
          summary?: Json
          title?: string
          tokens_in?: number | null
          tokens_out?: number | null
        }
        Relationships: []
      }
      guard_rules: {
        Row: {
          category: string
          code: string
          default_severity: string
          description_key: string
          disabled_reason: string | null
          enabled: boolean
          full_only: boolean
          params: Json
          updated_at: string
        }
        Insert: {
          category: string
          code: string
          default_severity: string
          description_key: string
          disabled_reason?: string | null
          enabled?: boolean
          full_only?: boolean
          params?: Json
          updated_at?: string
        }
        Update: {
          category?: string
          code?: string
          default_severity?: string
          description_key?: string
          disabled_reason?: string | null
          enabled?: boolean
          full_only?: boolean
          params?: Json
          updated_at?: string
        }
        Relationships: []
      }
      guard_runs: {
        Row: {
          error: string | null
          finished_at: string | null
          id: string
          new_count: number
          open_count: number
          resolved_count: number
          rule_errors: Json
          rules_run: string[]
          scope: string[] | null
          since: string | null
          started_at: string
          started_by: string | null
          status: string
          trigger: string
        }
        Insert: {
          error?: string | null
          finished_at?: string | null
          id?: string
          new_count?: number
          open_count?: number
          resolved_count?: number
          rule_errors?: Json
          rules_run?: string[]
          scope?: string[] | null
          since?: string | null
          started_at?: string
          started_by?: string | null
          status?: string
          trigger?: string
        }
        Update: {
          error?: string | null
          finished_at?: string | null
          id?: string
          new_count?: number
          open_count?: number
          resolved_count?: number
          rule_errors?: Json
          rules_run?: string[]
          scope?: string[] | null
          since?: string | null
          started_at?: string
          started_by?: string | null
          status?: string
          trigger?: string
        }
        Relationships: []
      }
      home_layout_defaults: {
        Row: {
          id: boolean
          layout: Json
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          id?: boolean
          layout: Json
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          id?: boolean
          layout?: Json
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: []
      }
      home_layouts: {
        Row: {
          layout: Json
          updated_at: string
          user_id: string
        }
        Insert: {
          layout: Json
          updated_at?: string
          user_id?: string
        }
        Update: {
          layout?: Json
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      import_cost_allocations: {
        Row: {
          amount_azn: number
          cost_line_id: string
          shipment_line_id: string
        }
        Insert: {
          amount_azn: number
          cost_line_id: string
          shipment_line_id: string
        }
        Update: {
          amount_azn?: number
          cost_line_id?: string
          shipment_line_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "import_cost_allocations_cost_line_id_fkey"
            columns: ["cost_line_id"]
            isOneToOne: false
            referencedRelation: "import_cost_lines"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_cost_allocations_shipment_line_id_fkey"
            columns: ["shipment_line_id"]
            isOneToOne: false
            referencedRelation: "import_shipment_lines"
            referencedColumns: ["id"]
          },
        ]
      }
      import_cost_lines: {
        Row: {
          added_at_status: string
          amount: number
          amount_typed: boolean
          cash_account_id: string | null
          cost_type: string
          created_at: string
          created_by: string | null
          currency_code: string
          description: string | null
          id: string
          is_capitalized: boolean
          is_estimate: boolean
          paid_now: boolean
          partner_id: string | null
          party_id: string | null
          position: number
          rate_to_azn: number
          shipment_id: string
          split_method: string
          vat_amount_azn: number
        }
        Insert: {
          added_at_status?: string
          amount?: number
          amount_typed?: boolean
          cash_account_id?: string | null
          cost_type: string
          created_at?: string
          created_by?: string | null
          currency_code?: string
          description?: string | null
          id?: string
          is_capitalized?: boolean
          is_estimate?: boolean
          paid_now?: boolean
          partner_id?: string | null
          party_id?: string | null
          position?: number
          rate_to_azn?: number
          shipment_id: string
          split_method?: string
          vat_amount_azn?: number
        }
        Update: {
          added_at_status?: string
          amount?: number
          amount_typed?: boolean
          cash_account_id?: string | null
          cost_type?: string
          created_at?: string
          created_by?: string | null
          currency_code?: string
          description?: string | null
          id?: string
          is_capitalized?: boolean
          is_estimate?: boolean
          paid_now?: boolean
          partner_id?: string | null
          party_id?: string | null
          position?: number
          rate_to_azn?: number
          shipment_id?: string
          split_method?: string
          vat_amount_azn?: number
        }
        Relationships: [
          {
            foreignKeyName: "import_cost_lines_cash_account_id_fkey"
            columns: ["cash_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_cost_lines_currency_code_fkey"
            columns: ["currency_code"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "import_cost_lines_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_cost_lines_party_id_party_fkey"
            columns: ["party_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_cost_lines_shipment_id_fkey"
            columns: ["shipment_id"]
            isOneToOne: false
            referencedRelation: "import_shipments"
            referencedColumns: ["id"]
          },
        ]
      }
      import_late_postings: {
        Row: {
          cost_line_id: string | null
          created_at: string
          id: string
          journal_entry_id: string | null
          shipment_id: string
          shipment_line_id: string
          to_cogs_azn: number
          to_stock_azn: number
        }
        Insert: {
          cost_line_id?: string | null
          created_at?: string
          id?: string
          journal_entry_id?: string | null
          shipment_id: string
          shipment_line_id: string
          to_cogs_azn: number
          to_stock_azn: number
        }
        Update: {
          cost_line_id?: string | null
          created_at?: string
          id?: string
          journal_entry_id?: string | null
          shipment_id?: string
          shipment_line_id?: string
          to_cogs_azn?: number
          to_stock_azn?: number
        }
        Relationships: [
          {
            foreignKeyName: "import_late_postings_cost_line_id_fkey"
            columns: ["cost_line_id"]
            isOneToOne: false
            referencedRelation: "import_cost_lines"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_late_postings_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "gl_orphaned_document_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_late_postings_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_late_postings_shipment_id_fkey"
            columns: ["shipment_id"]
            isOneToOne: false
            referencedRelation: "import_shipments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_late_postings_shipment_line_id_fkey"
            columns: ["shipment_line_id"]
            isOneToOne: false
            referencedRelation: "import_shipment_lines"
            referencedColumns: ["id"]
          },
        ]
      }
      import_operations: {
        Row: {
          created_at: string
          created_by: string | null
          idempotency_key: string
          kind: string
          result: Json
          shipment_id: string | null
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          idempotency_key: string
          kind: string
          result: Json
          shipment_id?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string | null
          idempotency_key?: string
          kind?: string
          result?: Json
          shipment_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "import_operations_shipment_id_fkey"
            columns: ["shipment_id"]
            isOneToOne: false
            referencedRelation: "import_shipments"
            referencedColumns: ["id"]
          },
        ]
      }
      import_payables: {
        Row: {
          amount_azn: number
          amount_fc: number
          booking_rate: number
          cost_line_id: string | null
          created_at: string
          currency_code: string
          document_date: string
          id: string
          journal_entry_id: string | null
          paid_azn: number
          paid_fc: number
          partner_id: string
          party_id: string | null
          shipment_id: string
          source: string
          status: string
        }
        Insert: {
          amount_azn: number
          amount_fc: number
          booking_rate: number
          cost_line_id?: string | null
          created_at?: string
          currency_code: string
          document_date: string
          id?: string
          journal_entry_id?: string | null
          paid_azn?: number
          paid_fc?: number
          partner_id: string
          party_id?: string | null
          shipment_id: string
          source: string
          status?: string
        }
        Update: {
          amount_azn?: number
          amount_fc?: number
          booking_rate?: number
          cost_line_id?: string | null
          created_at?: string
          currency_code?: string
          document_date?: string
          id?: string
          journal_entry_id?: string | null
          paid_azn?: number
          paid_fc?: number
          partner_id?: string
          party_id?: string | null
          shipment_id?: string
          source?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "import_payables_cost_line_id_fkey"
            columns: ["cost_line_id"]
            isOneToOne: false
            referencedRelation: "import_cost_lines"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_payables_currency_code_fkey"
            columns: ["currency_code"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "import_payables_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "gl_orphaned_document_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_payables_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_payables_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_payables_party_id_party_fkey"
            columns: ["party_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_payables_shipment_id_fkey"
            columns: ["shipment_id"]
            isOneToOne: false
            referencedRelation: "import_shipments"
            referencedColumns: ["id"]
          },
        ]
      }
      import_payment_splits: {
        Row: {
          account_id: string
          amount_azn: number
          id: string
          payment_id: string
          transaction_id: string | null
        }
        Insert: {
          account_id: string
          amount_azn: number
          id?: string
          payment_id: string
          transaction_id?: string | null
        }
        Update: {
          account_id?: string
          amount_azn?: number
          id?: string
          payment_id?: string
          transaction_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "import_payment_splits_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_payment_splits_payment_id_fkey"
            columns: ["payment_id"]
            isOneToOne: false
            referencedRelation: "import_payments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_payment_splits_transaction_id_fkey"
            columns: ["transaction_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id"]
          },
        ]
      }
      import_payments: {
        Row: {
          amount_azn: number
          amount_fc: number | null
          created_at: string
          created_by: string | null
          currency_code: string | null
          fx_difference_azn: number
          id: string
          journal_entry_id: string | null
          note: string | null
          payable_id: string
          payment_date: string
          payment_rate: number | null
          settled_azn: number | null
          shipment_id: string
        }
        Insert: {
          amount_azn: number
          amount_fc?: number | null
          created_at?: string
          created_by?: string | null
          currency_code?: string | null
          fx_difference_azn?: number
          id?: string
          journal_entry_id?: string | null
          note?: string | null
          payable_id: string
          payment_date: string
          payment_rate?: number | null
          settled_azn?: number | null
          shipment_id: string
        }
        Update: {
          amount_azn?: number
          amount_fc?: number | null
          created_at?: string
          created_by?: string | null
          currency_code?: string | null
          fx_difference_azn?: number
          id?: string
          journal_entry_id?: string | null
          note?: string | null
          payable_id?: string
          payment_date?: string
          payment_rate?: number | null
          settled_azn?: number | null
          shipment_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "import_payments_currency_code_fkey"
            columns: ["currency_code"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "import_payments_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "gl_orphaned_document_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_payments_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_payments_payable_id_fkey"
            columns: ["payable_id"]
            isOneToOne: false
            referencedRelation: "import_payables"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_payments_shipment_id_fkey"
            columns: ["shipment_id"]
            isOneToOne: false
            referencedRelation: "import_shipments"
            referencedColumns: ["id"]
          },
        ]
      }
      import_prepayments: {
        Row: {
          amount_azn: number
          amount_fc: number
          cost_line_id: string | null
          created_at: string
          created_by: string | null
          currency_code: string
          id: string
          journal_entry_id: string | null
          note: string | null
          partner_id: string
          party_id: string | null
          payable_id: string | null
          payment_date: string
          rate: number
          shipment_id: string
          status: string
        }
        Insert: {
          amount_azn: number
          amount_fc: number
          cost_line_id?: string | null
          created_at?: string
          created_by?: string | null
          currency_code: string
          id?: string
          journal_entry_id?: string | null
          note?: string | null
          partner_id: string
          party_id?: string | null
          payable_id?: string | null
          payment_date: string
          rate: number
          shipment_id: string
          status?: string
        }
        Update: {
          amount_azn?: number
          amount_fc?: number
          cost_line_id?: string | null
          created_at?: string
          created_by?: string | null
          currency_code?: string
          id?: string
          journal_entry_id?: string | null
          note?: string | null
          partner_id?: string
          party_id?: string | null
          payable_id?: string | null
          payment_date?: string
          rate?: number
          shipment_id?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "import_prepayments_cost_line_fk"
            columns: ["cost_line_id"]
            isOneToOne: false
            referencedRelation: "import_cost_lines"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_prepayments_currency_code_fkey"
            columns: ["currency_code"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "import_prepayments_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "gl_orphaned_document_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_prepayments_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_prepayments_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_prepayments_party_id_party_fkey"
            columns: ["party_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_prepayments_payable_id_fkey"
            columns: ["payable_id"]
            isOneToOne: false
            referencedRelation: "import_payables"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_prepayments_shipment_id_fkey"
            columns: ["shipment_id"]
            isOneToOne: false
            referencedRelation: "import_shipments"
            referencedColumns: ["id"]
          },
        ]
      }
      import_receipt_lines: {
        Row: {
          batch_id: string | null
          expected_qty_stock_unit: number | null
          id: string
          lot_id: string | null
          qty_stock_unit: number
          receipt_id: string
          shipment_line_id: string
          unit_cost_azn: number
          value_azn: number
          warehouse_id: string
        }
        Insert: {
          batch_id?: string | null
          expected_qty_stock_unit?: number | null
          id?: string
          lot_id?: string | null
          qty_stock_unit: number
          receipt_id: string
          shipment_line_id: string
          unit_cost_azn: number
          value_azn: number
          warehouse_id: string
        }
        Update: {
          batch_id?: string | null
          expected_qty_stock_unit?: number | null
          id?: string
          lot_id?: string | null
          qty_stock_unit?: number
          receipt_id?: string
          shipment_line_id?: string
          unit_cost_azn?: number
          value_azn?: number
          warehouse_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "import_receipt_lines_batch_id_fkey"
            columns: ["batch_id"]
            isOneToOne: false
            referencedRelation: "inventory_batches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_receipt_lines_lot_id_fkey"
            columns: ["lot_id"]
            isOneToOne: false
            referencedRelation: "stock_lots"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_receipt_lines_receipt_id_fkey"
            columns: ["receipt_id"]
            isOneToOne: false
            referencedRelation: "import_receipts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_receipt_lines_shipment_line_id_fkey"
            columns: ["shipment_line_id"]
            isOneToOne: false
            referencedRelation: "import_shipment_lines"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_receipt_lines_warehouse_id_fkey"
            columns: ["warehouse_id"]
            isOneToOne: false
            referencedRelation: "warehouses"
            referencedColumns: ["id"]
          },
        ]
      }
      import_receipts: {
        Row: {
          created_at: string
          created_by: string | null
          id: string
          journal_entry_id: string | null
          note: string | null
          number: string
          receipt_date: string
          shipment_id: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          id?: string
          journal_entry_id?: string | null
          note?: string | null
          number: string
          receipt_date: string
          shipment_id: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          id?: string
          journal_entry_id?: string | null
          note?: string | null
          number?: string
          receipt_date?: string
          shipment_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "import_receipts_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "gl_orphaned_document_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_receipts_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_receipts_shipment_id_fkey"
            columns: ["shipment_id"]
            isOneToOne: false
            referencedRelation: "import_shipments"
            referencedColumns: ["id"]
          },
        ]
      }
      import_shipment_events: {
        Row: {
          created_at: string
          created_by: string | null
          data: Json
          event_date: string
          id: string
          kind: string
          note: string | null
          shipment_id: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          data?: Json
          event_date: string
          id?: string
          kind: string
          note?: string | null
          shipment_id: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          data?: Json
          event_date?: string
          id?: string
          kind?: string
          note?: string | null
          shipment_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "import_shipment_events_shipment_id_fkey"
            columns: ["shipment_id"]
            isOneToOne: false
            referencedRelation: "import_shipments"
            referencedColumns: ["id"]
          },
        ]
      }
      import_shipment_line_warehouses: {
        Row: {
          created_at: string
          id: string
          qty_purchase: number
          qty_stock_unit: number
          shipment_line_id: string
          sort_order: number
          warehouse_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          qty_purchase: number
          qty_stock_unit: number
          shipment_line_id: string
          sort_order?: number
          warehouse_id: string
        }
        Update: {
          created_at?: string
          id?: string
          qty_purchase?: number
          qty_stock_unit?: number
          shipment_line_id?: string
          sort_order?: number
          warehouse_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "import_shipment_line_warehouses_shipment_line_id_fkey"
            columns: ["shipment_line_id"]
            isOneToOne: false
            referencedRelation: "import_shipment_lines"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_shipment_line_warehouses_warehouse_id_fkey"
            columns: ["warehouse_id"]
            isOneToOne: false
            referencedRelation: "warehouses"
            referencedColumns: ["id"]
          },
        ]
      }
      import_shipment_lines: {
        Row: {
          created_at: string
          duty_rate_pct: number
          exp_date: string | null
          hs_code: string | null
          id: string
          lot_no_planned: string | null
          mfg_date: string | null
          position: number
          product_id: string
          purchase_unit: string | null
          qty_purchase_unit: number
          qty_stock_unit: number
          shipment_id: string
          supplier_batch_no: string | null
          unit_price_fc: number
          volume_m3: number | null
          warehouse_id: string | null
          weight_kg: number | null
        }
        Insert: {
          created_at?: string
          duty_rate_pct?: number
          exp_date?: string | null
          hs_code?: string | null
          id?: string
          lot_no_planned?: string | null
          mfg_date?: string | null
          position?: number
          product_id: string
          purchase_unit?: string | null
          qty_purchase_unit: number
          qty_stock_unit: number
          shipment_id: string
          supplier_batch_no?: string | null
          unit_price_fc?: number
          volume_m3?: number | null
          warehouse_id?: string | null
          weight_kg?: number | null
        }
        Update: {
          created_at?: string
          duty_rate_pct?: number
          exp_date?: string | null
          hs_code?: string | null
          id?: string
          lot_no_planned?: string | null
          mfg_date?: string | null
          position?: number
          product_id?: string
          purchase_unit?: string | null
          qty_purchase_unit?: number
          qty_stock_unit?: number
          shipment_id?: string
          supplier_batch_no?: string | null
          unit_price_fc?: number
          volume_m3?: number | null
          warehouse_id?: string | null
          weight_kg?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "import_shipment_lines_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "product_category_paths"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "import_shipment_lines_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_shipment_lines_shipment_id_fkey"
            columns: ["shipment_id"]
            isOneToOne: false
            referencedRelation: "import_shipments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_shipment_lines_warehouse_id_fkey"
            columns: ["warehouse_id"]
            isOneToOne: false
            referencedRelation: "warehouses"
            referencedColumns: ["id"]
          },
        ]
      }
      import_shipments: {
        Row: {
          arrived_on: string | null
          cancel_reason: string | null
          cancelled_at: string | null
          carrier_id: string | null
          carrier_party_id: string | null
          cleared_on: string | null
          closed_at: string | null
          confirm_date: string | null
          confirmed_at: string | null
          created_at: string
          created_by: string | null
          currency_code: string
          custom_fields: Json
          customs_declaration_date: string | null
          customs_declaration_no: string | null
          customs_rate: number | null
          default_warehouse_id: string | null
          departed_on: string | null
          eta: string | null
          etd: string | null
          goods_rate_azn: number | null
          id: string
          incoterm: string | null
          invoice_date: string | null
          invoice_no: string | null
          invoice_rate: number
          notes: string | null
          number: string
          party_id: string | null
          status: string
          supplier_id: string | null
          tracking_no: string | null
          transport_mode: string | null
          updated_at: string
          vehicle_no: string | null
        }
        Insert: {
          arrived_on?: string | null
          cancel_reason?: string | null
          cancelled_at?: string | null
          carrier_id?: string | null
          carrier_party_id?: string | null
          cleared_on?: string | null
          closed_at?: string | null
          confirm_date?: string | null
          confirmed_at?: string | null
          created_at?: string
          created_by?: string | null
          currency_code?: string
          custom_fields?: Json
          customs_declaration_date?: string | null
          customs_declaration_no?: string | null
          customs_rate?: number | null
          default_warehouse_id?: string | null
          departed_on?: string | null
          eta?: string | null
          etd?: string | null
          goods_rate_azn?: number | null
          id?: string
          incoterm?: string | null
          invoice_date?: string | null
          invoice_no?: string | null
          invoice_rate?: number
          notes?: string | null
          number?: string
          party_id?: string | null
          status?: string
          supplier_id?: string | null
          tracking_no?: string | null
          transport_mode?: string | null
          updated_at?: string
          vehicle_no?: string | null
        }
        Update: {
          arrived_on?: string | null
          cancel_reason?: string | null
          cancelled_at?: string | null
          carrier_id?: string | null
          carrier_party_id?: string | null
          cleared_on?: string | null
          closed_at?: string | null
          confirm_date?: string | null
          confirmed_at?: string | null
          created_at?: string
          created_by?: string | null
          currency_code?: string
          custom_fields?: Json
          customs_declaration_date?: string | null
          customs_declaration_no?: string | null
          customs_rate?: number | null
          default_warehouse_id?: string | null
          departed_on?: string | null
          eta?: string | null
          etd?: string | null
          goods_rate_azn?: number | null
          id?: string
          incoterm?: string | null
          invoice_date?: string | null
          invoice_no?: string | null
          invoice_rate?: number
          notes?: string | null
          number?: string
          party_id?: string | null
          status?: string
          supplier_id?: string | null
          tracking_no?: string | null
          transport_mode?: string | null
          updated_at?: string
          vehicle_no?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "import_shipments_carrier_id_fkey"
            columns: ["carrier_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_shipments_carrier_party_id_party_fkey"
            columns: ["carrier_party_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_shipments_currency_code_fkey"
            columns: ["currency_code"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "import_shipments_default_warehouse_id_fkey"
            columns: ["default_warehouse_id"]
            isOneToOne: false
            referencedRelation: "warehouses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_shipments_party_id_party_fkey"
            columns: ["party_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "import_shipments_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id"]
          },
        ]
      }
      inventory_batch_consumptions: {
        Row: {
          batch_id: string | null
          cogs_amount: number
          created_at: string
          id: string
          product_id: string
          quantity: number
          sale_id: string | null
          sale_item_id: string | null
          source_id: string | null
          source_type: string | null
          unit_cost: number
        }
        Insert: {
          batch_id?: string | null
          cogs_amount: number
          created_at?: string
          id?: string
          product_id: string
          quantity: number
          sale_id?: string | null
          sale_item_id?: string | null
          source_id?: string | null
          source_type?: string | null
          unit_cost: number
        }
        Update: {
          batch_id?: string | null
          cogs_amount?: number
          created_at?: string
          id?: string
          product_id?: string
          quantity?: number
          sale_id?: string | null
          sale_item_id?: string | null
          source_id?: string | null
          source_type?: string | null
          unit_cost?: number
        }
        Relationships: [
          {
            foreignKeyName: "inventory_batch_consumptions_batch_id_fkey"
            columns: ["batch_id"]
            isOneToOne: false
            referencedRelation: "inventory_batches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inventory_batch_consumptions_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "product_category_paths"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "inventory_batch_consumptions_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inventory_batch_consumptions_sale_id_fkey"
            columns: ["sale_id"]
            isOneToOne: false
            referencedRelation: "sales"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inventory_batch_consumptions_sale_item_id_fkey"
            columns: ["sale_item_id"]
            isOneToOne: false
            referencedRelation: "sale_items"
            referencedColumns: ["id"]
          },
        ]
      }
      inventory_batches: {
        Row: {
          created_at: string
          document_id: string | null
          document_type: string
          id: string
          initial_qty: number
          lot_id: string | null
          product_id: string
          remaining_qty: number
          unit_cost: number
        }
        Insert: {
          created_at?: string
          document_id?: string | null
          document_type?: string
          id?: string
          initial_qty: number
          lot_id?: string | null
          product_id: string
          remaining_qty: number
          unit_cost: number
        }
        Update: {
          created_at?: string
          document_id?: string | null
          document_type?: string
          id?: string
          initial_qty?: number
          lot_id?: string | null
          product_id?: string
          remaining_qty?: number
          unit_cost?: number
        }
        Relationships: [
          {
            foreignKeyName: "inventory_batches_lot_id_fkey"
            columns: ["lot_id"]
            isOneToOne: false
            referencedRelation: "stock_lots"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inventory_batches_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "product_category_paths"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "inventory_batches_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      inventory_count_items: {
        Row: {
          actual_cut_pieces: Json | null
          actual_cut_sides: Json | null
          actual_full_sheets: number | null
          actual_qty: number | null
          applied_qty: number | null
          applied_value: number | null
          barcode: string | null
          count_id: string
          counted_at: string | null
          counted_by: string | null
          created_at: string
          difference: number | null
          drift_qty: number
          expected_cut_pieces: Json | null
          expected_cut_sides: Json | null
          expected_full_sheets: number | null
          expected_qty: number
          full_sheet_length_m: number | null
          id: string
          is_metric: boolean
          line_no: number
          product_code: string | null
          product_id: string
          product_name: string
          scanned_piece_ids: Json
          unit: string | null
          unit_cost: number
          updated_at: string
          variance_value: number | null
        }
        Insert: {
          actual_cut_pieces?: Json | null
          actual_cut_sides?: Json | null
          actual_full_sheets?: number | null
          actual_qty?: number | null
          applied_qty?: number | null
          applied_value?: number | null
          barcode?: string | null
          count_id: string
          counted_at?: string | null
          counted_by?: string | null
          created_at?: string
          difference?: number | null
          drift_qty?: number
          expected_cut_pieces?: Json | null
          expected_cut_sides?: Json | null
          expected_full_sheets?: number | null
          expected_qty?: number
          full_sheet_length_m?: number | null
          id?: string
          is_metric?: boolean
          line_no?: number
          product_code?: string | null
          product_id: string
          product_name: string
          scanned_piece_ids?: Json
          unit?: string | null
          unit_cost?: number
          updated_at?: string
          variance_value?: number | null
        }
        Update: {
          actual_cut_pieces?: Json | null
          actual_cut_sides?: Json | null
          actual_full_sheets?: number | null
          actual_qty?: number | null
          applied_qty?: number | null
          applied_value?: number | null
          barcode?: string | null
          count_id?: string
          counted_at?: string | null
          counted_by?: string | null
          created_at?: string
          difference?: number | null
          drift_qty?: number
          expected_cut_pieces?: Json | null
          expected_cut_sides?: Json | null
          expected_full_sheets?: number | null
          expected_qty?: number
          full_sheet_length_m?: number | null
          id?: string
          is_metric?: boolean
          line_no?: number
          product_code?: string | null
          product_id?: string
          product_name?: string
          scanned_piece_ids?: Json
          unit?: string | null
          unit_cost?: number
          updated_at?: string
          variance_value?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "inventory_count_items_count_id_fkey"
            columns: ["count_id"]
            isOneToOne: false
            referencedRelation: "inventory_counts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inventory_count_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "product_category_paths"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "inventory_count_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      inventory_count_responsibles: {
        Row: {
          added_at: string
          added_by: string | null
          count_id: string
          employee_id: string
          sort_order: number
        }
        Insert: {
          added_at?: string
          added_by?: string | null
          count_id: string
          employee_id: string
          sort_order?: number
        }
        Update: {
          added_at?: string
          added_by?: string | null
          count_id?: string
          employee_id?: string
          sort_order?: number
        }
        Relationships: [
          {
            foreignKeyName: "inventory_count_responsibles_count_id_fkey"
            columns: ["count_id"]
            isOneToOne: false
            referencedRelation: "inventory_counts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inventory_count_responsibles_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
        ]
      }
      inventory_counts: {
        Row: {
          book_as_of: string | null
          category_name: string | null
          count_date: string
          counted_count: number
          created_at: string
          created_by: string | null
          created_by_name: string | null
          document_number: string
          id: string
          journal_entry_id: string | null
          line_count: number
          notes: string | null
          post_revision: number
          posted_at: string | null
          posted_by: string | null
          responsible_name: string | null
          started_at: string | null
          status: string
          subcategory_name: string | null
          submitted_at: string | null
          total_shortage_value: number
          total_surplus_value: number
          total_variance_value: number
          unpost_reason: string | null
          unposted_at: string | null
          unposted_by: string | null
          updated_at: string
          warehouse_id: string
          warehouse_name: string | null
        }
        Insert: {
          book_as_of?: string | null
          category_name?: string | null
          count_date?: string
          counted_count?: number
          created_at?: string
          created_by?: string | null
          created_by_name?: string | null
          document_number: string
          id?: string
          journal_entry_id?: string | null
          line_count?: number
          notes?: string | null
          post_revision?: number
          posted_at?: string | null
          posted_by?: string | null
          responsible_name?: string | null
          started_at?: string | null
          status?: string
          subcategory_name?: string | null
          submitted_at?: string | null
          total_shortage_value?: number
          total_surplus_value?: number
          total_variance_value?: number
          unpost_reason?: string | null
          unposted_at?: string | null
          unposted_by?: string | null
          updated_at?: string
          warehouse_id: string
          warehouse_name?: string | null
        }
        Update: {
          book_as_of?: string | null
          category_name?: string | null
          count_date?: string
          counted_count?: number
          created_at?: string
          created_by?: string | null
          created_by_name?: string | null
          document_number?: string
          id?: string
          journal_entry_id?: string | null
          line_count?: number
          notes?: string | null
          post_revision?: number
          posted_at?: string | null
          posted_by?: string | null
          responsible_name?: string | null
          started_at?: string | null
          status?: string
          subcategory_name?: string | null
          submitted_at?: string | null
          total_shortage_value?: number
          total_surplus_value?: number
          total_variance_value?: number
          unpost_reason?: string | null
          unposted_at?: string | null
          unposted_by?: string | null
          updated_at?: string
          warehouse_id?: string
          warehouse_name?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "inventory_counts_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "gl_orphaned_document_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inventory_counts_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inventory_counts_warehouse_id_fkey"
            columns: ["warehouse_id"]
            isOneToOne: false
            referencedRelation: "warehouses"
            referencedColumns: ["id"]
          },
        ]
      }
      inventory_initial_balance_items: {
        Row: {
          created_at: string
          document_id: string
          exp_date: string | null
          id: string
          is_metric: boolean
          line_no: number
          line_total: number
          lot_no: string | null
          metric_total_meters: number | null
          mfg_date: string | null
          piece_lengths: Json | null
          product_code: string | null
          product_id: string
          product_name: string
          quantity: number
          supplier_batch_no: string | null
          unit: string | null
          unit_cost: number
        }
        Insert: {
          created_at?: string
          document_id: string
          exp_date?: string | null
          id?: string
          is_metric?: boolean
          line_no?: number
          line_total?: number
          lot_no?: string | null
          metric_total_meters?: number | null
          mfg_date?: string | null
          piece_lengths?: Json | null
          product_code?: string | null
          product_id: string
          product_name: string
          quantity?: number
          supplier_batch_no?: string | null
          unit?: string | null
          unit_cost?: number
        }
        Update: {
          created_at?: string
          document_id?: string
          exp_date?: string | null
          id?: string
          is_metric?: boolean
          line_no?: number
          line_total?: number
          lot_no?: string | null
          metric_total_meters?: number | null
          mfg_date?: string | null
          piece_lengths?: Json | null
          product_code?: string | null
          product_id?: string
          product_name?: string
          quantity?: number
          supplier_batch_no?: string | null
          unit?: string | null
          unit_cost?: number
        }
        Relationships: [
          {
            foreignKeyName: "inventory_initial_balance_items_document_id_fkey"
            columns: ["document_id"]
            isOneToOne: false
            referencedRelation: "inventory_initial_balances"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inventory_initial_balance_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "product_category_paths"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "inventory_initial_balance_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      inventory_initial_balances: {
        Row: {
          created_at: string
          created_by: string | null
          created_by_name: string | null
          doc_date: string
          document_number: string
          entry_type: string
          id: string
          notes: string | null
          posted_at: string | null
          posted_by: string | null
          status: string
          total_amount: number
          unpost_reason: string | null
          unposted_at: string | null
          unposted_by: string | null
          updated_at: string
          warehouse_id: string
          warehouse_name: string | null
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          created_by_name?: string | null
          doc_date?: string
          document_number: string
          entry_type?: string
          id?: string
          notes?: string | null
          posted_at?: string | null
          posted_by?: string | null
          status?: string
          total_amount?: number
          unpost_reason?: string | null
          unposted_at?: string | null
          unposted_by?: string | null
          updated_at?: string
          warehouse_id: string
          warehouse_name?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string | null
          created_by_name?: string | null
          doc_date?: string
          document_number?: string
          entry_type?: string
          id?: string
          notes?: string | null
          posted_at?: string | null
          posted_by?: string | null
          status?: string
          total_amount?: number
          unpost_reason?: string | null
          unposted_at?: string | null
          unposted_by?: string | null
          updated_at?: string
          warehouse_id?: string
          warehouse_name?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "inventory_initial_balances_warehouse_id_fkey"
            columns: ["warehouse_id"]
            isOneToOne: false
            referencedRelation: "warehouses"
            referencedColumns: ["id"]
          },
        ]
      }
      inventory_writeoffs: {
        Row: {
          checker_name: string
          created_at: string | null
          created_by: string | null
          document_number: string
          id: string
          items: Json
          notes: string | null
          sale_item_id: string | null
          total_cost: number | null
          warehouse_id: string | null
          writeoff_date: string | null
        }
        Insert: {
          checker_name: string
          created_at?: string | null
          created_by?: string | null
          document_number: string
          id?: string
          items?: Json
          notes?: string | null
          sale_item_id?: string | null
          total_cost?: number | null
          warehouse_id?: string | null
          writeoff_date?: string | null
        }
        Update: {
          checker_name?: string
          created_at?: string | null
          created_by?: string | null
          document_number?: string
          id?: string
          items?: Json
          notes?: string | null
          sale_item_id?: string | null
          total_cost?: number | null
          warehouse_id?: string | null
          writeoff_date?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "inventory_writeoffs_warehouse_id_fkey"
            columns: ["warehouse_id"]
            isOneToOne: false
            referencedRelation: "warehouses"
            referencedColumns: ["id"]
          },
        ]
      }
      invoice_amendments: {
        Row: {
          amended_at: string
          amended_by: string | null
          amended_by_name: string | null
          document_id: string
          document_type: string
          id: string
          new_values: Json
          old_values: Json
          reason: string
          revision: number
        }
        Insert: {
          amended_at?: string
          amended_by?: string | null
          amended_by_name?: string | null
          document_id: string
          document_type: string
          id?: string
          new_values: Json
          old_values: Json
          reason: string
          revision: number
        }
        Update: {
          amended_at?: string
          amended_by?: string | null
          amended_by_name?: string | null
          document_id?: string
          document_type?: string
          id?: string
          new_values?: Json
          old_values?: Json
          reason?: string
          revision?: number
        }
        Relationships: []
      }
      journal_entries: {
        Row: {
          created_by: string | null
          date: string | null
          description: string | null
          document_id: string | null
          document_type: string | null
          entry_date: string
          entry_no: string
          id: string
          idempotency_key: string | null
          memo: string | null
          posted_at: string
          reversal_of: string | null
          reversal_reason: string | null
          reversed_by: string | null
          source_id: string | null
          source_type: string
        }
        Insert: {
          created_by?: string | null
          date?: string | null
          description?: string | null
          document_id?: string | null
          document_type?: string | null
          entry_date?: string
          entry_no: string
          id?: string
          idempotency_key?: string | null
          memo?: string | null
          posted_at?: string
          reversal_of?: string | null
          reversal_reason?: string | null
          reversed_by?: string | null
          source_id?: string | null
          source_type: string
        }
        Update: {
          created_by?: string | null
          date?: string | null
          description?: string | null
          document_id?: string | null
          document_type?: string | null
          entry_date?: string
          entry_no?: string
          id?: string
          idempotency_key?: string | null
          memo?: string | null
          posted_at?: string
          reversal_of?: string | null
          reversal_reason?: string | null
          reversed_by?: string | null
          source_id?: string | null
          source_type?: string
        }
        Relationships: [
          {
            foreignKeyName: "journal_entries_reversal_of_fkey"
            columns: ["reversal_of"]
            isOneToOne: false
            referencedRelation: "gl_orphaned_document_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "journal_entries_reversal_of_fkey"
            columns: ["reversal_of"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "journal_entries_reversed_by_fkey"
            columns: ["reversed_by"]
            isOneToOne: false
            referencedRelation: "gl_orphaned_document_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "journal_entries_reversed_by_fkey"
            columns: ["reversed_by"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      journal_entry_lines: {
        Row: {
          account_id: string | null
          coa_id: string
          credit: number
          debit: number
          department_id: string | null
          id: string
          journal_entry_id: string
          line_memo: string | null
          partner_id: string | null
          partner_type: string | null
          project_id: string | null
        }
        Insert: {
          account_id?: string | null
          coa_id: string
          credit?: number
          debit?: number
          department_id?: string | null
          id?: string
          journal_entry_id: string
          line_memo?: string | null
          partner_id?: string | null
          partner_type?: string | null
          project_id?: string | null
        }
        Update: {
          account_id?: string | null
          coa_id?: string
          credit?: number
          debit?: number
          department_id?: string | null
          id?: string
          journal_entry_id?: string
          line_memo?: string | null
          partner_id?: string | null
          partner_type?: string | null
          project_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "journal_entry_lines_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "journal_entry_lines_coa_id_fkey"
            columns: ["coa_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "journal_entry_lines_coa_id_fkey"
            columns: ["coa_id"]
            isOneToOne: false
            referencedRelation: "gl_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "journal_entry_lines_department_id_fkey"
            columns: ["department_id"]
            isOneToOne: false
            referencedRelation: "employee_departments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "journal_entry_lines_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "gl_orphaned_document_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "journal_entry_lines_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "journal_entry_lines_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "journal_entry_lines_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
      mail_attachments: {
        Row: {
          created_at: string
          created_by: string | null
          file_name: string
          id: string
          message_id: string
          mime_type: string | null
          res_id: string
          res_model: string
          size_bytes: number | null
          storage_path: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          file_name: string
          id?: string
          message_id: string
          mime_type?: string | null
          res_id: string
          res_model: string
          size_bytes?: number | null
          storage_path: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          file_name?: string
          id?: string
          message_id?: string
          mime_type?: string | null
          res_id?: string
          res_model?: string
          size_bytes?: number | null
          storage_path?: string
        }
        Relationships: [
          {
            foreignKeyName: "mail_attachments_message_id_fkey"
            columns: ["message_id"]
            isOneToOne: false
            referencedRelation: "mail_messages"
            referencedColumns: ["id"]
          },
        ]
      }
      mail_followers: {
        Row: {
          added_by: string | null
          created_at: string
          id: string
          res_id: string
          res_model: string
          user_id: string
        }
        Insert: {
          added_by?: string | null
          created_at?: string
          id?: string
          res_id: string
          res_model: string
          user_id: string
        }
        Update: {
          added_by?: string | null
          created_at?: string
          id?: string
          res_id?: string
          res_model?: string
          user_id?: string
        }
        Relationships: []
      }
      mail_messages: {
        Row: {
          author_id: string | null
          author_name: string | null
          body: string
          created_at: string
          edited_at: string | null
          id: string
          kind: string
          res_id: string
          res_model: string
        }
        Insert: {
          author_id?: string | null
          author_name?: string | null
          body: string
          created_at?: string
          edited_at?: string | null
          id?: string
          kind?: string
          res_id: string
          res_model: string
        }
        Update: {
          author_id?: string | null
          author_name?: string | null
          body?: string
          created_at?: string
          edited_at?: string | null
          id?: string
          kind?: string
          res_id?: string
          res_model?: string
        }
        Relationships: []
      }
      monthly_commission_details: {
        Row: {
          applied_rate: number
          calculated_commission: number
          category_name: string
          category_sales_amount: number
          id: string
          monthly_commission_id: string | null
        }
        Insert: {
          applied_rate: number
          calculated_commission: number
          category_name: string
          category_sales_amount: number
          id?: string
          monthly_commission_id?: string | null
        }
        Update: {
          applied_rate?: number
          calculated_commission?: number
          category_name?: string
          category_sales_amount?: number
          id?: string
          monthly_commission_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "monthly_commission_details_monthly_commission_id_fkey"
            columns: ["monthly_commission_id"]
            isOneToOne: false
            referencedRelation: "monthly_commissions"
            referencedColumns: ["id"]
          },
        ]
      }
      monthly_commissions: {
        Row: {
          approved_at: string | null
          calculated_at: string | null
          id: string
          notes: string | null
          salesperson_id: string | null
          status: string | null
          total_commission_amount: number | null
          total_sales_amount: number | null
          year_month: string
        }
        Insert: {
          approved_at?: string | null
          calculated_at?: string | null
          id?: string
          notes?: string | null
          salesperson_id?: string | null
          status?: string | null
          total_commission_amount?: number | null
          total_sales_amount?: number | null
          year_month: string
        }
        Update: {
          approved_at?: string | null
          calculated_at?: string | null
          id?: string
          notes?: string | null
          salesperson_id?: string | null
          status?: string | null
          total_commission_amount?: number | null
          total_sales_amount?: number | null
          year_month?: string
        }
        Relationships: [
          {
            foreignKeyName: "monthly_commissions_salesperson_id_fkey"
            columns: ["salesperson_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
        ]
      }
      n8n_chat_histories: {
        Row: {
          id: number
          message: Json
          session_id: string
        }
        Insert: {
          id?: number
          message: Json
          session_id: string
        }
        Update: {
          id?: number
          message?: Json
          session_id?: string
        }
        Relationships: []
      }
      org_assignments: {
        Row: {
          basis: string | null
          created_at: string
          created_by: string | null
          employee_id: string
          end_date: string | null
          id: string
          is_acting: boolean
          position_id: string
          start_date: string
        }
        Insert: {
          basis?: string | null
          created_at?: string
          created_by?: string | null
          employee_id: string
          end_date?: string | null
          id?: string
          is_acting?: boolean
          position_id: string
          start_date: string
        }
        Update: {
          basis?: string | null
          created_at?: string
          created_by?: string | null
          employee_id?: string
          end_date?: string | null
          id?: string
          is_acting?: boolean
          position_id?: string
          start_date?: string
        }
        Relationships: [
          {
            foreignKeyName: "org_assignments_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "org_assignments_position_id_fkey"
            columns: ["position_id"]
            isOneToOne: false
            referencedRelation: "org_positions"
            referencedColumns: ["id"]
          },
        ]
      }
      org_changes: {
        Row: {
          applied_at: string | null
          apply_error: string | null
          basis: string | null
          change_type: string
          created_at: string
          created_by: string | null
          department_id: string | null
          effective_date: string
          id: string
          payload: Json
        }
        Insert: {
          applied_at?: string | null
          apply_error?: string | null
          basis?: string | null
          change_type: string
          created_at?: string
          created_by?: string | null
          department_id?: string | null
          effective_date: string
          id?: string
          payload?: Json
        }
        Update: {
          applied_at?: string | null
          apply_error?: string | null
          basis?: string | null
          change_type?: string
          created_at?: string
          created_by?: string | null
          department_id?: string | null
          effective_date?: string
          id?: string
          payload?: Json
        }
        Relationships: [
          {
            foreignKeyName: "org_changes_department_id_fkey"
            columns: ["department_id"]
            isOneToOne: false
            referencedRelation: "employee_departments"
            referencedColumns: ["id"]
          },
        ]
      }
      org_positions: {
        Row: {
          created_at: string
          department_id: string
          headcount: number
          id: string
          is_active: boolean
          is_head: boolean
          sort_order: number
          title: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          department_id: string
          headcount?: number
          id?: string
          is_active?: boolean
          is_head?: boolean
          sort_order?: number
          title: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          department_id?: string
          headcount?: number
          id?: string
          is_active?: boolean
          is_head?: boolean
          sort_order?: number
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "org_positions_department_id_fkey"
            columns: ["department_id"]
            isOneToOne: false
            referencedRelation: "employee_departments"
            referencedColumns: ["id"]
          },
        ]
      }
      owner_transaction_lines: {
        Row: {
          cost_amount: number
          created_at: string
          id: string
          line_no: number
          lots: Json | null
          net_amount: number
          owner_transaction_id: string
          price: number
          product_id: string
          quantity: number
          unit: string | null
          vat_amount: number
          warehouse_id: string | null
        }
        Insert: {
          cost_amount?: number
          created_at?: string
          id?: string
          line_no: number
          lots?: Json | null
          net_amount?: number
          owner_transaction_id: string
          price: number
          product_id: string
          quantity: number
          unit?: string | null
          vat_amount?: number
          warehouse_id?: string | null
        }
        Update: {
          cost_amount?: number
          created_at?: string
          id?: string
          line_no?: number
          lots?: Json | null
          net_amount?: number
          owner_transaction_id?: string
          price?: number
          product_id?: string
          quantity?: number
          unit?: string | null
          vat_amount?: number
          warehouse_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "owner_transaction_lines_owner_transaction_id_fkey"
            columns: ["owner_transaction_id"]
            isOneToOne: false
            referencedRelation: "owner_transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "owner_transaction_lines_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "product_category_paths"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "owner_transaction_lines_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "owner_transaction_lines_warehouse_id_fkey"
            columns: ["warehouse_id"]
            isOneToOne: false
            referencedRelation: "warehouses"
            referencedColumns: ["id"]
          },
        ]
      }
      owner_transactions: {
        Row: {
          account_id: string | null
          amount: number
          cancel_journal_entry_id: string | null
          cancel_reason: string | null
          cancelled_at: string | null
          cancelled_by: string | null
          created_at: string
          created_by: string | null
          doc_date: string
          doc_no: string
          id: string
          idempotency_key: string | null
          journal_entry_id: string | null
          kind: string
          mode: string | null
          model: string
          notes: string | null
          offset_from: string | null
          offset_to: string | null
          owner_id: string
          settle: string | null
          settled_amount: number | null
          status: string
          tx_id: string | null
        }
        Insert: {
          account_id?: string | null
          amount: number
          cancel_journal_entry_id?: string | null
          cancel_reason?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          created_at?: string
          created_by?: string | null
          doc_date: string
          doc_no: string
          id?: string
          idempotency_key?: string | null
          journal_entry_id?: string | null
          kind: string
          mode?: string | null
          model?: string
          notes?: string | null
          offset_from?: string | null
          offset_to?: string | null
          owner_id: string
          settle?: string | null
          settled_amount?: number | null
          status?: string
          tx_id?: string | null
        }
        Update: {
          account_id?: string | null
          amount?: number
          cancel_journal_entry_id?: string | null
          cancel_reason?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          created_at?: string
          created_by?: string | null
          doc_date?: string
          doc_no?: string
          id?: string
          idempotency_key?: string | null
          journal_entry_id?: string | null
          kind?: string
          mode?: string | null
          model?: string
          notes?: string | null
          offset_from?: string | null
          offset_to?: string | null
          owner_id?: string
          settle?: string | null
          settled_amount?: number | null
          status?: string
          tx_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "owner_transactions_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "owner_transactions_owner_id_fkey"
            columns: ["owner_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
        ]
      }
      partners: {
        Row: {
          address: string | null
          bank_name: string | null
          code: string | null
          company_name: string | null
          created_at: string
          credit_limit: number
          custom_fields: Json
          customer_id: string | null
          default_price_tier: string | null
          deleted_at: string | null
          director_name: string | null
          email: string | null
          entity_type: string
          full_name: string | null
          iban: string | null
          id: string
          is_broker: boolean
          is_carrier: boolean
          is_consignee: boolean
          is_customer: boolean
          is_deleted: boolean
          is_owner: boolean
          is_supplier: boolean
          merged_into_id: string | null
          name: string
          payment_terms_days: number
          phone: string | null
          supplier_id: string | null
          updated_at: string | null
          voen: string | null
        }
        Insert: {
          address?: string | null
          bank_name?: string | null
          code?: string | null
          company_name?: string | null
          created_at?: string
          credit_limit?: number
          custom_fields?: Json
          customer_id?: string | null
          default_price_tier?: string | null
          deleted_at?: string | null
          director_name?: string | null
          email?: string | null
          entity_type?: string
          full_name?: string | null
          iban?: string | null
          id?: string
          is_broker?: boolean
          is_carrier?: boolean
          is_consignee?: boolean
          is_customer?: boolean
          is_deleted?: boolean
          is_owner?: boolean
          is_supplier?: boolean
          merged_into_id?: string | null
          name: string
          payment_terms_days?: number
          phone?: string | null
          supplier_id?: string | null
          updated_at?: string | null
          voen?: string | null
        }
        Update: {
          address?: string | null
          bank_name?: string | null
          code?: string | null
          company_name?: string | null
          created_at?: string
          credit_limit?: number
          custom_fields?: Json
          customer_id?: string | null
          default_price_tier?: string | null
          deleted_at?: string | null
          director_name?: string | null
          email?: string | null
          entity_type?: string
          full_name?: string | null
          iban?: string | null
          id?: string
          is_broker?: boolean
          is_carrier?: boolean
          is_consignee?: boolean
          is_customer?: boolean
          is_deleted?: boolean
          is_owner?: boolean
          is_supplier?: boolean
          merged_into_id?: string | null
          name?: string
          payment_terms_days?: number
          phone?: string | null
          supplier_id?: string | null
          updated_at?: string | null
          voen?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "partners_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "partners_merged_into_id_fkey"
            columns: ["merged_into_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "partners_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id"]
          },
        ]
      }
      party_contacts: {
        Row: {
          created_at: string
          created_by: string | null
          id: string
          is_primary: boolean
          kind: string
          label: string | null
          partner_id: string
          updated_at: string | null
          value: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          id?: string
          is_primary?: boolean
          kind: string
          label?: string | null
          partner_id: string
          updated_at?: string | null
          value: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          id?: string
          is_primary?: boolean
          kind?: string
          label?: string | null
          partner_id?: string
          updated_at?: string | null
          value?: string
        }
        Relationships: [
          {
            foreignKeyName: "party_contacts_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
        ]
      }
      party_migration_log: {
        Row: {
          column_name: string | null
          created_at: string
          created_by: string | null
          id: number
          new_value: Json | null
          old_value: Json | null
          row_id: string | null
          run_id: string
          step: string
          table_name: string
          undone_at: string | null
        }
        Insert: {
          column_name?: string | null
          created_at?: string
          created_by?: string | null
          id?: number
          new_value?: Json | null
          old_value?: Json | null
          row_id?: string | null
          run_id: string
          step: string
          table_name: string
          undone_at?: string | null
        }
        Update: {
          column_name?: string | null
          created_at?: string
          created_by?: string | null
          id?: number
          new_value?: Json | null
          old_value?: Json | null
          row_id?: string | null
          run_id?: string
          step?: string
          table_name?: string
          undone_at?: string | null
        }
        Relationships: []
      }
      payments: {
        Row: {
          amount: number
          amount_fc: number | null
          cash_account_id: string
          created_at: string
          created_by: string | null
          currency_code: string | null
          id: string
          idempotency_key: string | null
          journal_entry_id: string | null
          partner_id: string
          payment_date: string
          payment_method: string
          payment_type: string
          rate: number | null
          reference_note: string | null
          transaction_id: string | null
        }
        Insert: {
          amount: number
          amount_fc?: number | null
          cash_account_id: string
          created_at?: string
          created_by?: string | null
          currency_code?: string | null
          id?: string
          idempotency_key?: string | null
          journal_entry_id?: string | null
          partner_id: string
          payment_date?: string
          payment_method: string
          payment_type: string
          rate?: number | null
          reference_note?: string | null
          transaction_id?: string | null
        }
        Update: {
          amount?: number
          amount_fc?: number | null
          cash_account_id?: string
          created_at?: string
          created_by?: string | null
          currency_code?: string | null
          id?: string
          idempotency_key?: string | null
          journal_entry_id?: string | null
          partner_id?: string
          payment_date?: string
          payment_method?: string
          payment_type?: string
          rate?: number | null
          reference_note?: string | null
          transaction_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "payments_cash_account_id_fkey"
            columns: ["cash_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payments_currency_code_fkey"
            columns: ["currency_code"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "payments_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "gl_orphaned_document_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payments_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payments_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payments_transaction_id_fkey"
            columns: ["transaction_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id"]
          },
        ]
      }
      payroll_rate_sets: {
        Row: {
          country: string
          created_at: string
          created_by: string | null
          effective_from: string
          id: string
          name: string
          notes: string | null
          rules: Json
          sector: string
          updated_at: string
        }
        Insert: {
          country?: string
          created_at?: string
          created_by?: string | null
          effective_from: string
          id?: string
          name: string
          notes?: string | null
          rules: Json
          sector?: string
          updated_at?: string
        }
        Update: {
          country?: string
          created_at?: string
          created_by?: string | null
          effective_from?: string
          id?: string
          name?: string
          notes?: string | null
          rules?: Json
          sector?: string
          updated_at?: string
        }
        Relationships: []
      }
      payrolls: {
        Row: {
          account_id: string | null
          advances_deducted: number
          base_salary: number
          bonuses_commissions: number
          created_at: string
          dsmf_employee: number
          dsmf_employer: number
          employee_id: string
          gross_salary: number
          id: string
          income_tax: number
          its_employee: number
          its_employer: number
          medical_employee: number | null
          medical_employer: number | null
          net_salary: number
          notes: string | null
          other_deductions: number
          paid_at: string | null
          period_month: number
          period_year: number
          rate_set_id: string | null
          salary_payment_id: string | null
          status: string
          taxable_income: number
          transaction_id: string | null
          updated_at: string
        }
        Insert: {
          account_id?: string | null
          advances_deducted?: number
          base_salary?: number
          bonuses_commissions?: number
          created_at?: string
          dsmf_employee?: number
          dsmf_employer?: number
          employee_id: string
          gross_salary?: number
          id?: string
          income_tax?: number
          its_employee?: number
          its_employer?: number
          medical_employee?: number | null
          medical_employer?: number | null
          net_salary?: number
          notes?: string | null
          other_deductions?: number
          paid_at?: string | null
          period_month: number
          period_year: number
          rate_set_id?: string | null
          salary_payment_id?: string | null
          status?: string
          taxable_income?: number
          transaction_id?: string | null
          updated_at?: string
        }
        Update: {
          account_id?: string | null
          advances_deducted?: number
          base_salary?: number
          bonuses_commissions?: number
          created_at?: string
          dsmf_employee?: number
          dsmf_employer?: number
          employee_id?: string
          gross_salary?: number
          id?: string
          income_tax?: number
          its_employee?: number
          its_employer?: number
          medical_employee?: number | null
          medical_employer?: number | null
          net_salary?: number
          notes?: string | null
          other_deductions?: number
          paid_at?: string | null
          period_month?: number
          period_year?: number
          rate_set_id?: string | null
          salary_payment_id?: string | null
          status?: string
          taxable_income?: number
          transaction_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "payrolls_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payrolls_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payrolls_rate_set_id_fkey"
            columns: ["rate_set_id"]
            isOneToOne: false
            referencedRelation: "payroll_rate_sets"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payrolls_salary_payment_id_fkey"
            columns: ["salary_payment_id"]
            isOneToOne: false
            referencedRelation: "salary_payments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payrolls_transaction_id_fkey"
            columns: ["transaction_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id"]
          },
        ]
      }
      polywood_inventory_items: {
        Row: {
          created_at: string
          id: string
          is_full_sheet: boolean
          length_m: number
          product_id: string
          quantity: number
        }
        Insert: {
          created_at?: string
          id?: string
          is_full_sheet?: boolean
          length_m: number
          product_id: string
          quantity?: number
        }
        Update: {
          created_at?: string
          id?: string
          is_full_sheet?: boolean
          length_m?: number
          product_id?: string
          quantity?: number
        }
        Relationships: [
          {
            foreignKeyName: "polywood_inventory_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "product_category_paths"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "polywood_inventory_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      polywood_pieces: {
        Row: {
          barcode: string | null
          consumed_by_document_id: string | null
          created_at: string
          id: string
          length_m: number
          lot_id: string | null
          notes: string | null
          parent_piece_id: string | null
          piece_type: string
          product_id: string
          qr_code: string | null
          sale_item_id: string | null
          side_l: number | null
          side_w: number | null
          source_document_id: string | null
          status: string
          updated_at: string
          warehouse_id: string
        }
        Insert: {
          barcode?: string | null
          consumed_by_document_id?: string | null
          created_at?: string
          id?: string
          length_m: number
          lot_id?: string | null
          notes?: string | null
          parent_piece_id?: string | null
          piece_type?: string
          product_id: string
          qr_code?: string | null
          sale_item_id?: string | null
          side_l?: number | null
          side_w?: number | null
          source_document_id?: string | null
          status?: string
          updated_at?: string
          warehouse_id: string
        }
        Update: {
          barcode?: string | null
          consumed_by_document_id?: string | null
          created_at?: string
          id?: string
          length_m?: number
          lot_id?: string | null
          notes?: string | null
          parent_piece_id?: string | null
          piece_type?: string
          product_id?: string
          qr_code?: string | null
          sale_item_id?: string | null
          side_l?: number | null
          side_w?: number | null
          source_document_id?: string | null
          status?: string
          updated_at?: string
          warehouse_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "polywood_pieces_lot_id_fkey"
            columns: ["lot_id"]
            isOneToOne: false
            referencedRelation: "stock_lots"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "polywood_pieces_parent_piece_id_fkey"
            columns: ["parent_piece_id"]
            isOneToOne: false
            referencedRelation: "polywood_pieces"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "polywood_pieces_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "product_category_paths"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "polywood_pieces_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "polywood_pieces_sale_item_id_fkey"
            columns: ["sale_item_id"]
            isOneToOne: false
            referencedRelation: "sale_items"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "polywood_pieces_warehouse_id_fkey"
            columns: ["warehouse_id"]
            isOneToOne: false
            referencedRelation: "warehouses"
            referencedColumns: ["id"]
          },
        ]
      }
      product_bom: {
        Row: {
          component_product_id: string
          created_at: string
          id: string
          parent_product_id: string
          quantity: number
        }
        Insert: {
          component_product_id: string
          created_at?: string
          id?: string
          parent_product_id: string
          quantity?: number
        }
        Update: {
          component_product_id?: string
          created_at?: string
          id?: string
          parent_product_id?: string
          quantity?: number
        }
        Relationships: [
          {
            foreignKeyName: "product_bom_component_product_id_fkey"
            columns: ["component_product_id"]
            isOneToOne: false
            referencedRelation: "product_category_paths"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "product_bom_component_product_id_fkey"
            columns: ["component_product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "product_bom_parent_product_id_fkey"
            columns: ["parent_product_id"]
            isOneToOne: false
            referencedRelation: "product_category_paths"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "product_bom_parent_product_id_fkey"
            columns: ["parent_product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      product_units: {
        Row: {
          created_at: string
          factor: number
          for_purchase: boolean
          for_sale: boolean
          id: string
          is_approx: boolean
          product_id: string
          purchase_price: number | null
          sale_price: number | null
          unit: string
        }
        Insert: {
          created_at?: string
          factor: number
          for_purchase?: boolean
          for_sale?: boolean
          id?: string
          is_approx?: boolean
          product_id: string
          purchase_price?: number | null
          sale_price?: number | null
          unit: string
        }
        Update: {
          created_at?: string
          factor?: number
          for_purchase?: boolean
          for_sale?: boolean
          id?: string
          is_approx?: boolean
          product_id?: string
          purchase_price?: number | null
          sale_price?: number | null
          unit?: string
        }
        Relationships: [
          {
            foreignKeyName: "product_units_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "product_category_paths"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "product_units_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      production_bom_items: {
        Row: {
          bom_id: string
          created_at: string
          id: string
          product_code: string | null
          product_id: string
          product_name: string
          quantity: number
          unit: string | null
          unit_cost: number
          warehouse_id: string | null
          warehouse_name: string | null
        }
        Insert: {
          bom_id: string
          created_at?: string
          id?: string
          product_code?: string | null
          product_id: string
          product_name: string
          quantity: number
          unit?: string | null
          unit_cost?: number
          warehouse_id?: string | null
          warehouse_name?: string | null
        }
        Update: {
          bom_id?: string
          created_at?: string
          id?: string
          product_code?: string | null
          product_id?: string
          product_name?: string
          quantity?: number
          unit?: string | null
          unit_cost?: number
          warehouse_id?: string | null
          warehouse_name?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "production_bom_items_bom_id_fkey"
            columns: ["bom_id"]
            isOneToOne: false
            referencedRelation: "production_boms"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "production_bom_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "product_category_paths"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "production_bom_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "production_bom_items_warehouse_id_fkey"
            columns: ["warehouse_id"]
            isOneToOne: false
            referencedRelation: "warehouses"
            referencedColumns: ["id"]
          },
        ]
      }
      production_boms: {
        Row: {
          created_at: string
          finished_product_id: string
          id: string
          name: string
          notes: string | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          finished_product_id: string
          id?: string
          name: string
          notes?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          finished_product_id?: string
          id?: string
          name?: string
          notes?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "production_boms_finished_product_id_fkey"
            columns: ["finished_product_id"]
            isOneToOne: false
            referencedRelation: "product_category_paths"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "production_boms_finished_product_id_fkey"
            columns: ["finished_product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      production_contractors: {
        Row: {
          calculated_fee: number | null
          commission_percentage: number | null
          contractor_name: string
          created_at: string | null
          id: string
          production_order_id: string | null
          status: string | null
        }
        Insert: {
          calculated_fee?: number | null
          commission_percentage?: number | null
          contractor_name: string
          created_at?: string | null
          id?: string
          production_order_id?: string | null
          status?: string | null
        }
        Update: {
          calculated_fee?: number | null
          commission_percentage?: number | null
          contractor_name?: string
          created_at?: string | null
          id?: string
          production_order_id?: string | null
          status?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "production_contractors_production_order_id_fkey"
            columns: ["production_order_id"]
            isOneToOne: false
            referencedRelation: "production_orders"
            referencedColumns: ["id"]
          },
        ]
      }
      production_contracts: {
        Row: {
          advance_payment: number | null
          content: string | null
          contract_date: string | null
          contract_no: string | null
          contract_number: string | null
          created_at: string | null
          customer_id: string | null
          customer_name: string | null
          delivery_date: string | null
          delivery_terms: string | null
          deposit_amount: number | null
          discount_amount: number | null
          expected_delivery_date: string | null
          id: string
          installation_fee: number | null
          notes: string | null
          party_id: string | null
          payment_terms: string | null
          production_order_id: string | null
          project_code: string | null
          project_name: string | null
          project_scope: string | null
          remaining_amount: number | null
          remaining_balance: number | null
          status: string | null
          terms: string | null
          title: string | null
          total_amount: number | null
          transport_fee: number | null
          updated_at: string | null
        }
        Insert: {
          advance_payment?: number | null
          content?: string | null
          contract_date?: string | null
          contract_no?: string | null
          contract_number?: string | null
          created_at?: string | null
          customer_id?: string | null
          customer_name?: string | null
          delivery_date?: string | null
          delivery_terms?: string | null
          deposit_amount?: number | null
          discount_amount?: number | null
          expected_delivery_date?: string | null
          id?: string
          installation_fee?: number | null
          notes?: string | null
          party_id?: string | null
          payment_terms?: string | null
          production_order_id?: string | null
          project_code?: string | null
          project_name?: string | null
          project_scope?: string | null
          remaining_amount?: number | null
          remaining_balance?: number | null
          status?: string | null
          terms?: string | null
          title?: string | null
          total_amount?: number | null
          transport_fee?: number | null
          updated_at?: string | null
        }
        Update: {
          advance_payment?: number | null
          content?: string | null
          contract_date?: string | null
          contract_no?: string | null
          contract_number?: string | null
          created_at?: string | null
          customer_id?: string | null
          customer_name?: string | null
          delivery_date?: string | null
          delivery_terms?: string | null
          deposit_amount?: number | null
          discount_amount?: number | null
          expected_delivery_date?: string | null
          id?: string
          installation_fee?: number | null
          notes?: string | null
          party_id?: string | null
          payment_terms?: string | null
          production_order_id?: string | null
          project_code?: string | null
          project_name?: string | null
          project_scope?: string | null
          remaining_amount?: number | null
          remaining_balance?: number | null
          status?: string | null
          terms?: string | null
          title?: string | null
          total_amount?: number | null
          transport_fee?: number | null
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "production_contracts_party_id_party_fkey"
            columns: ["party_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "production_contracts_production_order_id_fkey"
            columns: ["production_order_id"]
            isOneToOne: false
            referencedRelation: "production_orders"
            referencedColumns: ["id"]
          },
        ]
      }
      production_expenses: {
        Row: {
          account_id: string | null
          account_name: string | null
          amount: number
          category: string
          created_at: string | null
          created_by: string | null
          created_by_name: string | null
          description: string | null
          expense_date: string | null
          finance_expense_id: string | null
          finance_transaction_id: string | null
          id: string
          is_posted_to_finance: boolean | null
          notes: string | null
          production_order_id: string | null
        }
        Insert: {
          account_id?: string | null
          account_name?: string | null
          amount?: number
          category: string
          created_at?: string | null
          created_by?: string | null
          created_by_name?: string | null
          description?: string | null
          expense_date?: string | null
          finance_expense_id?: string | null
          finance_transaction_id?: string | null
          id?: string
          is_posted_to_finance?: boolean | null
          notes?: string | null
          production_order_id?: string | null
        }
        Update: {
          account_id?: string | null
          account_name?: string | null
          amount?: number
          category?: string
          created_at?: string | null
          created_by?: string | null
          created_by_name?: string | null
          description?: string | null
          expense_date?: string | null
          finance_expense_id?: string | null
          finance_transaction_id?: string | null
          id?: string
          is_posted_to_finance?: boolean | null
          notes?: string | null
          production_order_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "production_expenses_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "production_expenses_finance_expense_id_fkey"
            columns: ["finance_expense_id"]
            isOneToOne: false
            referencedRelation: "expenses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "production_expenses_production_order_id_fkey"
            columns: ["production_order_id"]
            isOneToOne: false
            referencedRelation: "production_orders"
            referencedColumns: ["id"]
          },
        ]
      }
      production_materials: {
        Row: {
          created_at: string | null
          created_by: string | null
          created_by_name: string | null
          id: string
          inventory_mode: string | null
          issued: boolean | null
          issued_at: string | null
          issued_qty: number | null
          line_cost: number | null
          lots: Json | null
          notes: string | null
          planned_qty: number | null
          polywood_cut_details: Json | null
          polywood_length_m: number | null
          polywood_sale_mode: string | null
          product_code: string | null
          product_id: string | null
          product_name: string | null
          production_order_id: string | null
          qty: number | null
          quantity: number | null
          stage_label: string | null
          stage_no: number | null
          total_price: number | null
          unit: string | null
          unit_cost: number | null
          unit_price: number | null
          warehouse_id: string | null
          warehouse_name: string | null
        }
        Insert: {
          created_at?: string | null
          created_by?: string | null
          created_by_name?: string | null
          id?: string
          inventory_mode?: string | null
          issued?: boolean | null
          issued_at?: string | null
          issued_qty?: number | null
          line_cost?: number | null
          lots?: Json | null
          notes?: string | null
          planned_qty?: number | null
          polywood_cut_details?: Json | null
          polywood_length_m?: number | null
          polywood_sale_mode?: string | null
          product_code?: string | null
          product_id?: string | null
          product_name?: string | null
          production_order_id?: string | null
          qty?: number | null
          quantity?: number | null
          stage_label?: string | null
          stage_no?: number | null
          total_price?: number | null
          unit?: string | null
          unit_cost?: number | null
          unit_price?: number | null
          warehouse_id?: string | null
          warehouse_name?: string | null
        }
        Update: {
          created_at?: string | null
          created_by?: string | null
          created_by_name?: string | null
          id?: string
          inventory_mode?: string | null
          issued?: boolean | null
          issued_at?: string | null
          issued_qty?: number | null
          line_cost?: number | null
          lots?: Json | null
          notes?: string | null
          planned_qty?: number | null
          polywood_cut_details?: Json | null
          polywood_length_m?: number | null
          polywood_sale_mode?: string | null
          product_code?: string | null
          product_id?: string | null
          product_name?: string | null
          production_order_id?: string | null
          qty?: number | null
          quantity?: number | null
          stage_label?: string | null
          stage_no?: number | null
          total_price?: number | null
          unit?: string | null
          unit_cost?: number | null
          unit_price?: number | null
          warehouse_id?: string | null
          warehouse_name?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "production_materials_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "product_category_paths"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "production_materials_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "production_materials_production_order_id_fkey"
            columns: ["production_order_id"]
            isOneToOne: false
            referencedRelation: "production_orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "production_materials_warehouse_id_fkey"
            columns: ["warehouse_id"]
            isOneToOne: false
            referencedRelation: "warehouses"
            referencedColumns: ["id"]
          },
        ]
      }
      production_orders: {
        Row: {
          additional_cost: number | null
          additional_expenses: Json
          additional_expenses_total: number
          advance_account_id: string | null
          advance_payment: number | null
          advance_posted_at: string | null
          advance_transaction_id: string | null
          assigned_to: string | null
          client_signature: string | null
          code: string | null
          company_signature: string | null
          contract_date: string | null
          contractor_fee: number | null
          contractor_id: string | null
          contractor_name: string | null
          created_at: string | null
          created_by: string | null
          custom_fields: Json
          custom_product_id: string | null
          custom_workflow: string | null
          customer_id: string | null
          customer_name: string | null
          customer_party_id: string | null
          delivered_at: string | null
          description: string | null
          document_no: string | null
          end_date: string | null
          expected_delivery_date: string | null
          finished_goods_posted: boolean | null
          finished_product_id: string | null
          finished_product_name: string | null
          furniture_warehouse_id: string | null
          has_elevator: boolean | null
          id: string
          installation_address: string | null
          installation_cost: number
          installation_difficulty_notes: string | null
          installation_fee: number | null
          installation_floor: string | null
          installation_paid_by_customer: boolean
          installation_start_date: string | null
          installer_id: string | null
          materials_allocated: boolean
          net_profit: number | null
          notes: string | null
          order_no: string | null
          ousta_id: string | null
          payment_status: string | null
          priority: string | null
          produced_quantity: number | null
          production_model: string
          production_type: string | null
          profit_margin: number | null
          project_name: string
          project_scope: string | null
          quantity: number | null
          raw_material_warehouse_id: string | null
          remaining_balance: number | null
          sale_id: string | null
          shipping_cost: number
          shipping_date: string | null
          shipping_paid_by_customer: boolean
          start_date: string | null
          status: string | null
          subcontractor_fee_amount: number
          subcontractor_fee_percent: number
          subcontractor_id: string | null
          subcontractor_party_id: string | null
          supplier_id: string | null
          supplier_name: string | null
          supplier_party_id: string | null
          target_quantity: number | null
          terms: string | null
          terms_and_conditions: string | null
          total_cost: number | null
          total_expense_cost: number | null
          total_material_cost: number | null
          total_outsourcing_cost: number | null
          total_paid: number | null
          total_project_price: number | null
          type: string | null
          updated_at: string | null
          warehouse_id: string | null
          warehouse_name: string | null
        }
        Insert: {
          additional_cost?: number | null
          additional_expenses?: Json
          additional_expenses_total?: number
          advance_account_id?: string | null
          advance_payment?: number | null
          advance_posted_at?: string | null
          advance_transaction_id?: string | null
          assigned_to?: string | null
          client_signature?: string | null
          code?: string | null
          company_signature?: string | null
          contract_date?: string | null
          contractor_fee?: number | null
          contractor_id?: string | null
          contractor_name?: string | null
          created_at?: string | null
          created_by?: string | null
          custom_fields?: Json
          custom_product_id?: string | null
          custom_workflow?: string | null
          customer_id?: string | null
          customer_name?: string | null
          customer_party_id?: string | null
          delivered_at?: string | null
          description?: string | null
          document_no?: string | null
          end_date?: string | null
          expected_delivery_date?: string | null
          finished_goods_posted?: boolean | null
          finished_product_id?: string | null
          finished_product_name?: string | null
          furniture_warehouse_id?: string | null
          has_elevator?: boolean | null
          id?: string
          installation_address?: string | null
          installation_cost?: number
          installation_difficulty_notes?: string | null
          installation_fee?: number | null
          installation_floor?: string | null
          installation_paid_by_customer?: boolean
          installation_start_date?: string | null
          installer_id?: string | null
          materials_allocated?: boolean
          net_profit?: number | null
          notes?: string | null
          order_no?: string | null
          ousta_id?: string | null
          payment_status?: string | null
          priority?: string | null
          produced_quantity?: number | null
          production_model?: string
          production_type?: string | null
          profit_margin?: number | null
          project_name: string
          project_scope?: string | null
          quantity?: number | null
          raw_material_warehouse_id?: string | null
          remaining_balance?: number | null
          sale_id?: string | null
          shipping_cost?: number
          shipping_date?: string | null
          shipping_paid_by_customer?: boolean
          start_date?: string | null
          status?: string | null
          subcontractor_fee_amount?: number
          subcontractor_fee_percent?: number
          subcontractor_id?: string | null
          subcontractor_party_id?: string | null
          supplier_id?: string | null
          supplier_name?: string | null
          supplier_party_id?: string | null
          target_quantity?: number | null
          terms?: string | null
          terms_and_conditions?: string | null
          total_cost?: number | null
          total_expense_cost?: number | null
          total_material_cost?: number | null
          total_outsourcing_cost?: number | null
          total_paid?: number | null
          total_project_price?: number | null
          type?: string | null
          updated_at?: string | null
          warehouse_id?: string | null
          warehouse_name?: string | null
        }
        Update: {
          additional_cost?: number | null
          additional_expenses?: Json
          additional_expenses_total?: number
          advance_account_id?: string | null
          advance_payment?: number | null
          advance_posted_at?: string | null
          advance_transaction_id?: string | null
          assigned_to?: string | null
          client_signature?: string | null
          code?: string | null
          company_signature?: string | null
          contract_date?: string | null
          contractor_fee?: number | null
          contractor_id?: string | null
          contractor_name?: string | null
          created_at?: string | null
          created_by?: string | null
          custom_fields?: Json
          custom_product_id?: string | null
          custom_workflow?: string | null
          customer_id?: string | null
          customer_name?: string | null
          customer_party_id?: string | null
          delivered_at?: string | null
          description?: string | null
          document_no?: string | null
          end_date?: string | null
          expected_delivery_date?: string | null
          finished_goods_posted?: boolean | null
          finished_product_id?: string | null
          finished_product_name?: string | null
          furniture_warehouse_id?: string | null
          has_elevator?: boolean | null
          id?: string
          installation_address?: string | null
          installation_cost?: number
          installation_difficulty_notes?: string | null
          installation_fee?: number | null
          installation_floor?: string | null
          installation_paid_by_customer?: boolean
          installation_start_date?: string | null
          installer_id?: string | null
          materials_allocated?: boolean
          net_profit?: number | null
          notes?: string | null
          order_no?: string | null
          ousta_id?: string | null
          payment_status?: string | null
          priority?: string | null
          produced_quantity?: number | null
          production_model?: string
          production_type?: string | null
          profit_margin?: number | null
          project_name?: string
          project_scope?: string | null
          quantity?: number | null
          raw_material_warehouse_id?: string | null
          remaining_balance?: number | null
          sale_id?: string | null
          shipping_cost?: number
          shipping_date?: string | null
          shipping_paid_by_customer?: boolean
          start_date?: string | null
          status?: string | null
          subcontractor_fee_amount?: number
          subcontractor_fee_percent?: number
          subcontractor_id?: string | null
          subcontractor_party_id?: string | null
          supplier_id?: string | null
          supplier_name?: string | null
          supplier_party_id?: string | null
          target_quantity?: number | null
          terms?: string | null
          terms_and_conditions?: string | null
          total_cost?: number | null
          total_expense_cost?: number | null
          total_material_cost?: number | null
          total_outsourcing_cost?: number | null
          total_paid?: number | null
          total_project_price?: number | null
          type?: string | null
          updated_at?: string | null
          warehouse_id?: string | null
          warehouse_name?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "production_orders_advance_account_id_fkey"
            columns: ["advance_account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "production_orders_advance_transaction_id_fkey"
            columns: ["advance_transaction_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "production_orders_custom_product_id_fkey"
            columns: ["custom_product_id"]
            isOneToOne: false
            referencedRelation: "product_category_paths"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "production_orders_custom_product_id_fkey"
            columns: ["custom_product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "production_orders_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "production_orders_customer_party_id_party_fkey"
            columns: ["customer_party_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "production_orders_finished_product_id_fkey"
            columns: ["finished_product_id"]
            isOneToOne: false
            referencedRelation: "product_category_paths"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "production_orders_finished_product_id_fkey"
            columns: ["finished_product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "production_orders_furniture_warehouse_id_fkey"
            columns: ["furniture_warehouse_id"]
            isOneToOne: false
            referencedRelation: "warehouses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "production_orders_installer_id_fkey"
            columns: ["installer_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "production_orders_ousta_id_fkey"
            columns: ["ousta_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "production_orders_raw_material_warehouse_id_fkey"
            columns: ["raw_material_warehouse_id"]
            isOneToOne: false
            referencedRelation: "warehouses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "production_orders_sale_id_fkey"
            columns: ["sale_id"]
            isOneToOne: false
            referencedRelation: "sales"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "production_orders_subcontractor_id_fkey"
            columns: ["subcontractor_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "production_orders_subcontractor_party_id_party_fkey"
            columns: ["subcontractor_party_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "production_orders_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "production_orders_supplier_party_id_party_fkey"
            columns: ["supplier_party_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "production_orders_warehouse_id_fkey"
            columns: ["warehouse_id"]
            isOneToOne: false
            referencedRelation: "warehouses"
            referencedColumns: ["id"]
          },
        ]
      }
      production_outsourcing: {
        Row: {
          created_at: string | null
          description: string | null
          id: string
          material_description: string | null
          notes: string | null
          party_id: string | null
          price_per_sqm: number | null
          production_order_id: string | null
          sqm_quantity: number | null
          supplier_id: string | null
          supplier_name: string | null
          total_cost: number | null
        }
        Insert: {
          created_at?: string | null
          description?: string | null
          id?: string
          material_description?: string | null
          notes?: string | null
          party_id?: string | null
          price_per_sqm?: number | null
          production_order_id?: string | null
          sqm_quantity?: number | null
          supplier_id?: string | null
          supplier_name?: string | null
          total_cost?: number | null
        }
        Update: {
          created_at?: string | null
          description?: string | null
          id?: string
          material_description?: string | null
          notes?: string | null
          party_id?: string | null
          price_per_sqm?: number | null
          production_order_id?: string | null
          sqm_quantity?: number | null
          supplier_id?: string | null
          supplier_name?: string | null
          total_cost?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "production_outsourcing_party_id_party_fkey"
            columns: ["party_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "production_outsourcing_production_order_id_fkey"
            columns: ["production_order_id"]
            isOneToOne: false
            referencedRelation: "production_orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "production_outsourcing_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id"]
          },
        ]
      }
      production_stock_reservations: {
        Row: {
          consumed_at: string | null
          created_at: string
          id: string
          product_id: string
          production_material_id: string
          production_order_id: string
          quantity: number
          status: string
          warehouse_id: string | null
        }
        Insert: {
          consumed_at?: string | null
          created_at?: string
          id?: string
          product_id: string
          production_material_id: string
          production_order_id: string
          quantity: number
          status?: string
          warehouse_id?: string | null
        }
        Update: {
          consumed_at?: string | null
          created_at?: string
          id?: string
          product_id?: string
          production_material_id?: string
          production_order_id?: string
          quantity?: number
          status?: string
          warehouse_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "production_stock_reservations_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "product_category_paths"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "production_stock_reservations_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "production_stock_reservations_production_material_id_fkey"
            columns: ["production_material_id"]
            isOneToOne: true
            referencedRelation: "production_materials"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "production_stock_reservations_production_order_id_fkey"
            columns: ["production_order_id"]
            isOneToOne: false
            referencedRelation: "production_orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "production_stock_reservations_warehouse_id_fkey"
            columns: ["warehouse_id"]
            isOneToOne: false
            referencedRelation: "warehouses"
            referencedColumns: ["id"]
          },
        ]
      }
      products: {
        Row: {
          barcode: string | null
          base_length: number | null
          base_width: number | null
          brand: string | null
          buy_price: number | null
          buy_price_cut: number | null
          category: string | null
          category_id: string | null
          code: string
          color: string | null
          country_of_origin: string | null
          created_at: string | null
          custom_fields: Json
          cut_min_remnant: number | null
          cut_mode: string | null
          cut_step: number | null
          cut_unit_name: string | null
          exp_date: string | null
          extra_info: string | null
          full_sheet_length_m: number
          id: string
          image_url: string | null
          inventory_mode: string
          is_composite: boolean
          is_dimensional: boolean
          is_service: boolean
          lot_policy: string
          mfg_date: string | null
          min_stock: number | null
          min_stock_level: number | null
          name: string
          parent_id: string | null
          price_distributor: number | null
          price_wholesale: number | null
          qr_code: string | null
          sell_price: number | null
          sell_price_cut: number | null
          shelf_life_days: number | null
          stock: number | null
          sub_category_id: string | null
          subcategory: string | null
          unit: string | null
          weight: string | null
          weight_tolerance_pct: number | null
        }
        Insert: {
          barcode?: string | null
          base_length?: number | null
          base_width?: number | null
          brand?: string | null
          buy_price?: number | null
          buy_price_cut?: number | null
          category?: string | null
          category_id?: string | null
          code: string
          color?: string | null
          country_of_origin?: string | null
          created_at?: string | null
          custom_fields?: Json
          cut_min_remnant?: number | null
          cut_mode?: string | null
          cut_step?: number | null
          cut_unit_name?: string | null
          exp_date?: string | null
          extra_info?: string | null
          full_sheet_length_m?: number
          id?: string
          image_url?: string | null
          inventory_mode?: string
          is_composite?: boolean
          is_dimensional?: boolean
          is_service?: boolean
          lot_policy?: string
          mfg_date?: string | null
          min_stock?: number | null
          min_stock_level?: number | null
          name: string
          parent_id?: string | null
          price_distributor?: number | null
          price_wholesale?: number | null
          qr_code?: string | null
          sell_price?: number | null
          sell_price_cut?: number | null
          shelf_life_days?: number | null
          stock?: number | null
          sub_category_id?: string | null
          subcategory?: string | null
          unit?: string | null
          weight?: string | null
          weight_tolerance_pct?: number | null
        }
        Update: {
          barcode?: string | null
          base_length?: number | null
          base_width?: number | null
          brand?: string | null
          buy_price?: number | null
          buy_price_cut?: number | null
          category?: string | null
          category_id?: string | null
          code?: string
          color?: string | null
          country_of_origin?: string | null
          created_at?: string | null
          custom_fields?: Json
          cut_min_remnant?: number | null
          cut_mode?: string | null
          cut_step?: number | null
          cut_unit_name?: string | null
          exp_date?: string | null
          extra_info?: string | null
          full_sheet_length_m?: number
          id?: string
          image_url?: string | null
          inventory_mode?: string
          is_composite?: boolean
          is_dimensional?: boolean
          is_service?: boolean
          lot_policy?: string
          mfg_date?: string | null
          min_stock?: number | null
          min_stock_level?: number | null
          name?: string
          parent_id?: string | null
          price_distributor?: number | null
          price_wholesale?: number | null
          qr_code?: string | null
          sell_price?: number | null
          sell_price_cut?: number | null
          shelf_life_days?: number | null
          stock?: number | null
          sub_category_id?: string | null
          subcategory?: string | null
          unit?: string | null
          weight?: string | null
          weight_tolerance_pct?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "products_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "categories"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "products_parent_id_fkey"
            columns: ["parent_id"]
            isOneToOne: false
            referencedRelation: "product_category_paths"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "products_parent_id_fkey"
            columns: ["parent_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "products_sub_category_id_fkey"
            columns: ["sub_category_id"]
            isOneToOne: false
            referencedRelation: "sub_categories"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          avatar_url: string | null
          created_at: string | null
          email: string | null
          employee_id: string | null
          full_name: string | null
          id: string
          is_active: boolean | null
          permission_overrides: Json
          phone: string | null
          role_id: string | null
          scope_overrides: Json
          updated_at: string | null
        }
        Insert: {
          avatar_url?: string | null
          created_at?: string | null
          email?: string | null
          employee_id?: string | null
          full_name?: string | null
          id: string
          is_active?: boolean | null
          permission_overrides?: Json
          phone?: string | null
          role_id?: string | null
          scope_overrides?: Json
          updated_at?: string | null
        }
        Update: {
          avatar_url?: string | null
          created_at?: string | null
          email?: string | null
          employee_id?: string | null
          full_name?: string | null
          id?: string
          is_active?: boolean | null
          permission_overrides?: Json
          phone?: string | null
          role_id?: string | null
          scope_overrides?: Json
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "profiles_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "profiles_role_id_fkey"
            columns: ["role_id"]
            isOneToOne: false
            referencedRelation: "roles"
            referencedColumns: ["id"]
          },
        ]
      }
      projects: {
        Row: {
          code: string
          created_at: string
          created_by: string | null
          end_date: string | null
          id: string
          name: string
          partner_id: string | null
          start_date: string | null
          status: string
        }
        Insert: {
          code: string
          created_at?: string
          created_by?: string | null
          end_date?: string | null
          id?: string
          name: string
          partner_id?: string | null
          start_date?: string | null
          status?: string
        }
        Update: {
          code?: string
          created_at?: string
          created_by?: string | null
          end_date?: string | null
          id?: string
          name?: string
          partner_id?: string | null
          start_date?: string | null
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "projects_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
        ]
      }
      purchase_items: {
        Row: {
          currency: string
          exchange_rate: number
          exp_date: string | null
          id: string
          lot_no: string | null
          mfg_date: string | null
          piece_lengths: string | null
          product_code: string | null
          product_id: string | null
          product_name: string | null
          purchase_id: string | null
          quantity: number
          stock_quantity: number | null
          supplier_batch_no: string | null
          total_price: number
          unit: string | null
          unit_price: number
          vat_rate: number | null
        }
        Insert: {
          currency?: string
          exchange_rate?: number
          exp_date?: string | null
          id?: string
          lot_no?: string | null
          mfg_date?: string | null
          piece_lengths?: string | null
          product_code?: string | null
          product_id?: string | null
          product_name?: string | null
          purchase_id?: string | null
          quantity: number
          stock_quantity?: number | null
          supplier_batch_no?: string | null
          total_price: number
          unit?: string | null
          unit_price: number
          vat_rate?: number | null
        }
        Update: {
          currency?: string
          exchange_rate?: number
          exp_date?: string | null
          id?: string
          lot_no?: string | null
          mfg_date?: string | null
          piece_lengths?: string | null
          product_code?: string | null
          product_id?: string | null
          product_name?: string | null
          purchase_id?: string | null
          quantity?: number
          stock_quantity?: number | null
          supplier_batch_no?: string | null
          total_price?: number
          unit?: string | null
          unit_price?: number
          vat_rate?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "purchase_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "product_category_paths"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "purchase_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "purchase_items_purchase_id_fkey"
            columns: ["purchase_id"]
            isOneToOne: false
            referencedRelation: "purchases"
            referencedColumns: ["id"]
          },
        ]
      }
      purchase_requests: {
        Row: {
          created_at: string
          created_by: string | null
          id: string
          notes: string | null
          product_code: string | null
          product_id: string | null
          product_name: string
          production_order_id: string | null
          purchase_id: string | null
          quantity: number
          request_no: string
          source: string
          status: string
          unit: string | null
          updated_at: string
          warehouse_id: string | null
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          id?: string
          notes?: string | null
          product_code?: string | null
          product_id?: string | null
          product_name: string
          production_order_id?: string | null
          purchase_id?: string | null
          quantity: number
          request_no: string
          source?: string
          status?: string
          unit?: string | null
          updated_at?: string
          warehouse_id?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string | null
          id?: string
          notes?: string | null
          product_code?: string | null
          product_id?: string | null
          product_name?: string
          production_order_id?: string | null
          purchase_id?: string | null
          quantity?: number
          request_no?: string
          source?: string
          status?: string
          unit?: string | null
          updated_at?: string
          warehouse_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "purchase_requests_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "product_category_paths"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "purchase_requests_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "purchase_requests_production_order_id_fkey"
            columns: ["production_order_id"]
            isOneToOne: false
            referencedRelation: "production_orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "purchase_requests_purchase_id_fkey"
            columns: ["purchase_id"]
            isOneToOne: false
            referencedRelation: "purchases"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "purchase_requests_warehouse_id_fkey"
            columns: ["warehouse_id"]
            isOneToOne: false
            referencedRelation: "warehouses"
            referencedColumns: ["id"]
          },
        ]
      }
      purchases: {
        Row: {
          additional_cost: number | null
          additional_expenses: Json
          additional_expenses_total: number
          amend_revision: number
          contract_id: string | null
          created_at: string | null
          created_by: string | null
          currency: string
          currency_breakdown: Json
          custom_fields: Json
          debt_amount: number | null
          department_id: string | null
          doc_date: string | null
          due_date: string | null
          exchange_rate: number
          grand_total: number | null
          id: string
          invoice_number: string
          is_official: boolean
          notes: string | null
          paid_amount: number | null
          partner_id: string | null
          payments: Json
          posted_at: string | null
          project_id: string | null
          responsible_id: string | null
          responsible_name: string | null
          status: string | null
          subtotal_amount: number | null
          supplier_id: string | null
          total_amount: number | null
          total_fc: number | null
          updated_at: string | null
          vat_amount: number
          vat_inclusive: Json | null
          vat_mode: string
          vat_override_reason: string | null
          vat_rate: number
          warehouse_id: string | null
          warehouse_sent: boolean | null
          warehouse_sent_at: string | null
          warehouse_slip_id: string | null
          warehouse_slip_status: string | null
        }
        Insert: {
          additional_cost?: number | null
          additional_expenses?: Json
          additional_expenses_total?: number
          amend_revision?: number
          contract_id?: string | null
          created_at?: string | null
          created_by?: string | null
          currency?: string
          currency_breakdown?: Json
          custom_fields?: Json
          debt_amount?: number | null
          department_id?: string | null
          doc_date?: string | null
          due_date?: string | null
          exchange_rate?: number
          grand_total?: number | null
          id?: string
          invoice_number: string
          is_official?: boolean
          notes?: string | null
          paid_amount?: number | null
          partner_id?: string | null
          payments?: Json
          posted_at?: string | null
          project_id?: string | null
          responsible_id?: string | null
          responsible_name?: string | null
          status?: string | null
          subtotal_amount?: number | null
          supplier_id?: string | null
          total_amount?: number | null
          total_fc?: number | null
          updated_at?: string | null
          vat_amount?: number
          vat_inclusive?: Json | null
          vat_mode?: string
          vat_override_reason?: string | null
          vat_rate?: number
          warehouse_id?: string | null
          warehouse_sent?: boolean | null
          warehouse_sent_at?: string | null
          warehouse_slip_id?: string | null
          warehouse_slip_status?: string | null
        }
        Update: {
          additional_cost?: number | null
          additional_expenses?: Json
          additional_expenses_total?: number
          amend_revision?: number
          contract_id?: string | null
          created_at?: string | null
          created_by?: string | null
          currency?: string
          currency_breakdown?: Json
          custom_fields?: Json
          debt_amount?: number | null
          department_id?: string | null
          doc_date?: string | null
          due_date?: string | null
          exchange_rate?: number
          grand_total?: number | null
          id?: string
          invoice_number?: string
          is_official?: boolean
          notes?: string | null
          paid_amount?: number | null
          partner_id?: string | null
          payments?: Json
          posted_at?: string | null
          project_id?: string | null
          responsible_id?: string | null
          responsible_name?: string | null
          status?: string | null
          subtotal_amount?: number | null
          supplier_id?: string | null
          total_amount?: number | null
          total_fc?: number | null
          updated_at?: string | null
          vat_amount?: number
          vat_inclusive?: Json | null
          vat_mode?: string
          vat_override_reason?: string | null
          vat_rate?: number
          warehouse_id?: string | null
          warehouse_sent?: boolean | null
          warehouse_sent_at?: string | null
          warehouse_slip_id?: string | null
          warehouse_slip_status?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "purchases_contract_id_fkey"
            columns: ["contract_id"]
            isOneToOne: false
            referencedRelation: "contracts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "purchases_department_id_fkey"
            columns: ["department_id"]
            isOneToOne: false
            referencedRelation: "employee_departments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "purchases_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "purchases_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "purchases_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "purchases_warehouse_id_fkey"
            columns: ["warehouse_id"]
            isOneToOne: false
            referencedRelation: "warehouses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "purchases_warehouse_slip_id_fkey"
            columns: ["warehouse_slip_id"]
            isOneToOne: false
            referencedRelation: "warehouse_slips"
            referencedColumns: ["id"]
          },
        ]
      }
      quotations: {
        Row: {
          created_at: string
          created_by: string | null
          currency: string
          deal_id: string
          discount: number
          discount_fc: number | null
          exchange_rate: number
          id: string
          items_json: Json
          notes: string | null
          production_order_id: string | null
          quote_number: string
          sale_id: string | null
          status: string
          tax: number
          tax_fc: number | null
          total_amount: number
          total_fc: number | null
          updated_at: string
          valid_until: string | null
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          currency?: string
          deal_id: string
          discount?: number
          discount_fc?: number | null
          exchange_rate?: number
          id?: string
          items_json?: Json
          notes?: string | null
          production_order_id?: string | null
          quote_number: string
          sale_id?: string | null
          status?: string
          tax?: number
          tax_fc?: number | null
          total_amount?: number
          total_fc?: number | null
          updated_at?: string
          valid_until?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string | null
          currency?: string
          deal_id?: string
          discount?: number
          discount_fc?: number | null
          exchange_rate?: number
          id?: string
          items_json?: Json
          notes?: string | null
          production_order_id?: string | null
          quote_number?: string
          sale_id?: string | null
          status?: string
          tax?: number
          tax_fc?: number | null
          total_amount?: number
          total_fc?: number | null
          updated_at?: string
          valid_until?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "quotations_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quotations_deal_id_fkey"
            columns: ["deal_id"]
            isOneToOne: false
            referencedRelation: "deals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quotations_production_order_id_fkey"
            columns: ["production_order_id"]
            isOneToOne: false
            referencedRelation: "production_orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quotations_sale_id_fkey"
            columns: ["sale_id"]
            isOneToOne: false
            referencedRelation: "sales"
            referencedColumns: ["id"]
          },
        ]
      }
      roles: {
        Row: {
          created_at: string | null
          description: string | null
          id: string
          is_system: boolean | null
          name: string
          permissions: Json | null
          scopes: Json
        }
        Insert: {
          created_at?: string | null
          description?: string | null
          id?: string
          is_system?: boolean | null
          name: string
          permissions?: Json | null
          scopes?: Json
        }
        Update: {
          created_at?: string | null
          description?: string | null
          id?: string
          is_system?: boolean | null
          name?: string
          permissions?: Json | null
          scopes?: Json
        }
        Relationships: []
      }
      salary_payments: {
        Row: {
          account_id: string | null
          amount: number
          created_at: string | null
          employee_id: string | null
          id: string
          month_year: string
          notes: string | null
        }
        Insert: {
          account_id?: string | null
          amount: number
          created_at?: string | null
          employee_id?: string | null
          id?: string
          month_year: string
          notes?: string | null
        }
        Update: {
          account_id?: string | null
          amount?: number
          created_at?: string | null
          employee_id?: string | null
          id?: string
          month_year?: string
          notes?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "salary_payments_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "salary_payments_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
        ]
      }
      sale_item_components: {
        Row: {
          component_product_id: string
          created_at: string
          id: string
          qty_per_unit: number
          sale_id: string
          sale_item_id: string
          total_qty: number
          warehouse_id: string | null
        }
        Insert: {
          component_product_id: string
          created_at?: string
          id?: string
          qty_per_unit: number
          sale_id: string
          sale_item_id: string
          total_qty: number
          warehouse_id?: string | null
        }
        Update: {
          component_product_id?: string
          created_at?: string
          id?: string
          qty_per_unit?: number
          sale_id?: string
          sale_item_id?: string
          total_qty?: number
          warehouse_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "sale_item_components_component_product_id_fkey"
            columns: ["component_product_id"]
            isOneToOne: false
            referencedRelation: "product_category_paths"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "sale_item_components_component_product_id_fkey"
            columns: ["component_product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sale_item_components_sale_id_fkey"
            columns: ["sale_id"]
            isOneToOne: false
            referencedRelation: "sales"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sale_item_components_sale_item_id_fkey"
            columns: ["sale_item_id"]
            isOneToOne: false
            referencedRelation: "sale_items"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sale_item_components_warehouse_id_fkey"
            columns: ["warehouse_id"]
            isOneToOne: false
            referencedRelation: "warehouses"
            referencedColumns: ["id"]
          },
        ]
      }
      sale_items: {
        Row: {
          barcode: string | null
          cogs_amount: number
          currency: string
          cut_piece_id: string | null
          discount_amount: number | null
          discount_percent: number | null
          discount_type: string
          exchange_rate: number
          extra_info: string | null
          id: string
          line_total: number | null
          lots: Json | null
          piece_count: number
          polywood_area_m2: number | null
          polywood_cut_details: Json | null
          polywood_cutting_option: string | null
          polywood_edge_option: string | null
          polywood_length_m: number | null
          polywood_pieces: number | null
          polywood_sale_mode: string | null
          polywood_total_area_m2: number | null
          polywood_width_m: number | null
          price_tier: string
          product_code: string | null
          product_id: string | null
          product_name: string | null
          quantity: number
          sale_id: string | null
          sale_item_type: string
          sku: string | null
          stock_quantity: number | null
          tax_amount: number | null
          tax_percent: number | null
          total_amount: number | null
          total_price: number | null
          unit: string | null
          unit_name: string | null
          unit_price: number
          vat_amount: number | null
          vat_rate: number | null
          warehouse_id: string | null
          warehouse_name: string | null
        }
        Insert: {
          barcode?: string | null
          cogs_amount?: number
          currency?: string
          cut_piece_id?: string | null
          discount_amount?: number | null
          discount_percent?: number | null
          discount_type?: string
          exchange_rate?: number
          extra_info?: string | null
          id?: string
          line_total?: number | null
          lots?: Json | null
          piece_count?: number
          polywood_area_m2?: number | null
          polywood_cut_details?: Json | null
          polywood_cutting_option?: string | null
          polywood_edge_option?: string | null
          polywood_length_m?: number | null
          polywood_pieces?: number | null
          polywood_sale_mode?: string | null
          polywood_total_area_m2?: number | null
          polywood_width_m?: number | null
          price_tier?: string
          product_code?: string | null
          product_id?: string | null
          product_name?: string | null
          quantity: number
          sale_id?: string | null
          sale_item_type?: string
          sku?: string | null
          stock_quantity?: number | null
          tax_amount?: number | null
          tax_percent?: number | null
          total_amount?: number | null
          total_price?: number | null
          unit?: string | null
          unit_name?: string | null
          unit_price: number
          vat_amount?: number | null
          vat_rate?: number | null
          warehouse_id?: string | null
          warehouse_name?: string | null
        }
        Update: {
          barcode?: string | null
          cogs_amount?: number
          currency?: string
          cut_piece_id?: string | null
          discount_amount?: number | null
          discount_percent?: number | null
          discount_type?: string
          exchange_rate?: number
          extra_info?: string | null
          id?: string
          line_total?: number | null
          lots?: Json | null
          piece_count?: number
          polywood_area_m2?: number | null
          polywood_cut_details?: Json | null
          polywood_cutting_option?: string | null
          polywood_edge_option?: string | null
          polywood_length_m?: number | null
          polywood_pieces?: number | null
          polywood_sale_mode?: string | null
          polywood_total_area_m2?: number | null
          polywood_width_m?: number | null
          price_tier?: string
          product_code?: string | null
          product_id?: string | null
          product_name?: string | null
          quantity?: number
          sale_id?: string | null
          sale_item_type?: string
          sku?: string | null
          stock_quantity?: number | null
          tax_amount?: number | null
          tax_percent?: number | null
          total_amount?: number | null
          total_price?: number | null
          unit?: string | null
          unit_name?: string | null
          unit_price?: number
          vat_amount?: number | null
          vat_rate?: number | null
          warehouse_id?: string | null
          warehouse_name?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "sale_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "product_category_paths"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "sale_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sale_items_sale_id_fkey"
            columns: ["sale_id"]
            isOneToOne: false
            referencedRelation: "sales"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sale_items_warehouse_id_fkey"
            columns: ["warehouse_id"]
            isOneToOne: false
            referencedRelation: "warehouses"
            referencedColumns: ["id"]
          },
        ]
      }
      sales: {
        Row: {
          additional_cost: number | null
          additional_expenses: Json
          additional_expenses_total: number
          amend_revision: number
          cogs_journal_entry_id: string | null
          contract_id: string | null
          created_at: string | null
          created_by: string | null
          currency: string
          currency_breakdown: Json
          custom_fields: Json
          customer_id: string | null
          customer_name: string | null
          debt_amount: number | null
          delivery_address: string | null
          delivery_fee: number | null
          delivery_type: string | null
          department_id: string | null
          discount_total: number | null
          doc_date: string | null
          doc_no: string | null
          due_date: string | null
          exchange_rate: number
          grand_total: number | null
          id: string
          inventory_deducted_at: string | null
          invoice_number: string | null
          is_official: boolean
          issued_by: string | null
          items: Json | null
          note: string | null
          notes: string | null
          paid_amount: number | null
          partner_id: string | null
          payment_type: string | null
          payments: Json | null
          posted_at: string | null
          production_order_id: string | null
          project_id: string | null
          remaining_balance: number | null
          salesperson_id: string | null
          seller_id: string | null
          seller_name: string | null
          status: string | null
          subtotal: number | null
          subtotal_amount: number | null
          total_amount: number | null
          total_cogs: number
          total_fc: number | null
          updated_at: string | null
          vat_amount: number
          vat_inclusive: Json | null
          vat_mode: string
          vat_override_reason: string | null
          vat_rate: number
          vat_total: number | null
          warehouse_id: string | null
          warehouse_name: string | null
          warehouse_sent: boolean | null
          warehouse_sent_at: string | null
          warehouse_slip_id: string | null
          warehouse_slip_status: string | null
        }
        Insert: {
          additional_cost?: number | null
          additional_expenses?: Json
          additional_expenses_total?: number
          amend_revision?: number
          cogs_journal_entry_id?: string | null
          contract_id?: string | null
          created_at?: string | null
          created_by?: string | null
          currency?: string
          currency_breakdown?: Json
          custom_fields?: Json
          customer_id?: string | null
          customer_name?: string | null
          debt_amount?: number | null
          delivery_address?: string | null
          delivery_fee?: number | null
          delivery_type?: string | null
          department_id?: string | null
          discount_total?: number | null
          doc_date?: string | null
          doc_no?: string | null
          due_date?: string | null
          exchange_rate?: number
          grand_total?: number | null
          id?: string
          inventory_deducted_at?: string | null
          invoice_number?: string | null
          is_official?: boolean
          issued_by?: string | null
          items?: Json | null
          note?: string | null
          notes?: string | null
          paid_amount?: number | null
          partner_id?: string | null
          payment_type?: string | null
          payments?: Json | null
          posted_at?: string | null
          production_order_id?: string | null
          project_id?: string | null
          remaining_balance?: number | null
          salesperson_id?: string | null
          seller_id?: string | null
          seller_name?: string | null
          status?: string | null
          subtotal?: number | null
          subtotal_amount?: number | null
          total_amount?: number | null
          total_cogs?: number
          total_fc?: number | null
          updated_at?: string | null
          vat_amount?: number
          vat_inclusive?: Json | null
          vat_mode?: string
          vat_override_reason?: string | null
          vat_rate?: number
          vat_total?: number | null
          warehouse_id?: string | null
          warehouse_name?: string | null
          warehouse_sent?: boolean | null
          warehouse_sent_at?: string | null
          warehouse_slip_id?: string | null
          warehouse_slip_status?: string | null
        }
        Update: {
          additional_cost?: number | null
          additional_expenses?: Json
          additional_expenses_total?: number
          amend_revision?: number
          cogs_journal_entry_id?: string | null
          contract_id?: string | null
          created_at?: string | null
          created_by?: string | null
          currency?: string
          currency_breakdown?: Json
          custom_fields?: Json
          customer_id?: string | null
          customer_name?: string | null
          debt_amount?: number | null
          delivery_address?: string | null
          delivery_fee?: number | null
          delivery_type?: string | null
          department_id?: string | null
          discount_total?: number | null
          doc_date?: string | null
          doc_no?: string | null
          due_date?: string | null
          exchange_rate?: number
          grand_total?: number | null
          id?: string
          inventory_deducted_at?: string | null
          invoice_number?: string | null
          is_official?: boolean
          issued_by?: string | null
          items?: Json | null
          note?: string | null
          notes?: string | null
          paid_amount?: number | null
          partner_id?: string | null
          payment_type?: string | null
          payments?: Json | null
          posted_at?: string | null
          production_order_id?: string | null
          project_id?: string | null
          remaining_balance?: number | null
          salesperson_id?: string | null
          seller_id?: string | null
          seller_name?: string | null
          status?: string | null
          subtotal?: number | null
          subtotal_amount?: number | null
          total_amount?: number | null
          total_cogs?: number
          total_fc?: number | null
          updated_at?: string | null
          vat_amount?: number
          vat_inclusive?: Json | null
          vat_mode?: string
          vat_override_reason?: string | null
          vat_rate?: number
          vat_total?: number | null
          warehouse_id?: string | null
          warehouse_name?: string | null
          warehouse_sent?: boolean | null
          warehouse_sent_at?: string | null
          warehouse_slip_id?: string | null
          warehouse_slip_status?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "sales_cogs_journal_entry_id_fkey"
            columns: ["cogs_journal_entry_id"]
            isOneToOne: false
            referencedRelation: "gl_orphaned_document_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sales_cogs_journal_entry_id_fkey"
            columns: ["cogs_journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sales_contract_id_fkey"
            columns: ["contract_id"]
            isOneToOne: false
            referencedRelation: "contracts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sales_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sales_department_id_fkey"
            columns: ["department_id"]
            isOneToOne: false
            referencedRelation: "employee_departments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sales_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sales_production_order_id_fkey"
            columns: ["production_order_id"]
            isOneToOne: false
            referencedRelation: "production_orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sales_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sales_salesperson_id_fkey"
            columns: ["salesperson_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sales_warehouse_id_fkey"
            columns: ["warehouse_id"]
            isOneToOne: false
            referencedRelation: "warehouses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sales_warehouse_slip_id_fkey"
            columns: ["warehouse_slip_id"]
            isOneToOne: false
            referencedRelation: "warehouse_slips"
            referencedColumns: ["id"]
          },
        ]
      }
      sales_commissions: {
        Row: {
          commission_amount: number
          commission_rate: number
          created_at: string
          employee_id: string | null
          id: string
          payroll_id: string | null
          product_category: string | null
          product_name: string | null
          sale_amount: number
          sale_doc_no: string | null
          sale_id: string
          seller_name: string | null
          status: string
        }
        Insert: {
          commission_amount?: number
          commission_rate?: number
          created_at?: string
          employee_id?: string | null
          id?: string
          payroll_id?: string | null
          product_category?: string | null
          product_name?: string | null
          sale_amount?: number
          sale_doc_no?: string | null
          sale_id: string
          seller_name?: string | null
          status?: string
        }
        Update: {
          commission_amount?: number
          commission_rate?: number
          created_at?: string
          employee_id?: string | null
          id?: string
          payroll_id?: string | null
          product_category?: string | null
          product_name?: string | null
          sale_amount?: number
          sale_doc_no?: string | null
          sale_id?: string
          seller_name?: string | null
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "sales_commissions_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sales_commissions_payroll_id_fkey"
            columns: ["payroll_id"]
            isOneToOne: false
            referencedRelation: "salary_payments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sales_commissions_sale_id_fkey"
            columns: ["sale_id"]
            isOneToOne: false
            referencedRelation: "sales"
            referencedColumns: ["id"]
          },
        ]
      }
      settings: {
        Row: {
          address: string | null
          company_name: string | null
          id: string
          logo_url: string | null
          phone: string | null
          updated_at: string | null
          voen: string | null
        }
        Insert: {
          address?: string | null
          company_name?: string | null
          id?: string
          logo_url?: string | null
          phone?: string | null
          updated_at?: string | null
          voen?: string | null
        }
        Update: {
          address?: string | null
          company_name?: string | null
          id?: string
          logo_url?: string | null
          phone?: string | null
          updated_at?: string | null
          voen?: string | null
        }
        Relationships: []
      }
      stock_lot_balances: {
        Row: {
          is_unassigned: boolean
          lot_id: string
          product_id: string
          qty: number
          updated_at: string
          warehouse_id: string
        }
        Insert: {
          is_unassigned?: boolean
          lot_id: string
          product_id: string
          qty?: number
          updated_at?: string
          warehouse_id: string
        }
        Update: {
          is_unassigned?: boolean
          lot_id?: string
          product_id?: string
          qty?: number
          updated_at?: string
          warehouse_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "stock_lot_balances_lot_id_fkey"
            columns: ["lot_id"]
            isOneToOne: false
            referencedRelation: "stock_lots"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_lot_balances_warehouse_id_fkey"
            columns: ["warehouse_id"]
            isOneToOne: false
            referencedRelation: "warehouses"
            referencedColumns: ["id"]
          },
        ]
      }
      stock_lot_events: {
        Row: {
          created_at: string
          created_by: string | null
          event: string
          id: string
          lot_id: string
          new_values: Json | null
          old_values: Json | null
          reason: string | null
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          event: string
          id?: string
          lot_id: string
          new_values?: Json | null
          old_values?: Json | null
          reason?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string | null
          event?: string
          id?: string
          lot_id?: string
          new_values?: Json | null
          old_values?: Json | null
          reason?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "stock_lot_events_lot_id_fkey"
            columns: ["lot_id"]
            isOneToOne: false
            referencedRelation: "stock_lots"
            referencedColumns: ["id"]
          },
        ]
      }
      stock_lot_movements: {
        Row: {
          balance_after: number
          counterparty_id: string | null
          counterparty_type: string
          created_by: string | null
          doc_id: string | null
          doc_line_id: string | null
          doc_no: string | null
          doc_type: string | null
          id: string
          kind: string
          lot_id: string
          movement_date: string
          pick_mode: string
          product_id: string
          qty_delta: number
          recorded_at: string
          reverses_movement_id: string | null
          warehouse_id: string
        }
        Insert: {
          balance_after: number
          counterparty_id?: string | null
          counterparty_type?: string
          created_by?: string | null
          doc_id?: string | null
          doc_line_id?: string | null
          doc_no?: string | null
          doc_type?: string | null
          id?: string
          kind: string
          lot_id: string
          movement_date?: string
          pick_mode: string
          product_id: string
          qty_delta: number
          recorded_at?: string
          reverses_movement_id?: string | null
          warehouse_id: string
        }
        Update: {
          balance_after?: number
          counterparty_id?: string | null
          counterparty_type?: string
          created_by?: string | null
          doc_id?: string | null
          doc_line_id?: string | null
          doc_no?: string | null
          doc_type?: string | null
          id?: string
          kind?: string
          lot_id?: string
          movement_date?: string
          pick_mode?: string
          product_id?: string
          qty_delta?: number
          recorded_at?: string
          reverses_movement_id?: string | null
          warehouse_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "stock_lot_movements_lot_id_fkey"
            columns: ["lot_id"]
            isOneToOne: false
            referencedRelation: "stock_lots"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_lot_movements_reverses_movement_id_fkey"
            columns: ["reverses_movement_id"]
            isOneToOne: false
            referencedRelation: "stock_lot_movements"
            referencedColumns: ["id"]
          },
        ]
      }
      stock_lots: {
        Row: {
          created_at: string
          created_by: string | null
          custom_fields: Json
          customs_declaration_no: string | null
          exp_date: string | null
          id: string
          import_shipment_id: string | null
          inventory_batch_id: string | null
          lot_no: string
          mfg_date: string | null
          notes: string | null
          origin_doc_id: string | null
          origin_doc_no: string | null
          origin_doc_type: string | null
          origin_line_id: string | null
          origin_type: string
          product_id: string
          qty_received: number
          received_date: string | null
          status: string
          supplier_batch_no: string | null
          supplier_id: string | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          custom_fields?: Json
          customs_declaration_no?: string | null
          exp_date?: string | null
          id?: string
          import_shipment_id?: string | null
          inventory_batch_id?: string | null
          lot_no: string
          mfg_date?: string | null
          notes?: string | null
          origin_doc_id?: string | null
          origin_doc_no?: string | null
          origin_doc_type?: string | null
          origin_line_id?: string | null
          origin_type?: string
          product_id: string
          qty_received?: number
          received_date?: string | null
          status?: string
          supplier_batch_no?: string | null
          supplier_id?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          custom_fields?: Json
          customs_declaration_no?: string | null
          exp_date?: string | null
          id?: string
          import_shipment_id?: string | null
          inventory_batch_id?: string | null
          lot_no?: string
          mfg_date?: string | null
          notes?: string | null
          origin_doc_id?: string | null
          origin_doc_no?: string | null
          origin_doc_type?: string | null
          origin_line_id?: string | null
          origin_type?: string
          product_id?: string
          qty_received?: number
          received_date?: string | null
          status?: string
          supplier_batch_no?: string | null
          supplier_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "stock_lots_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "product_category_paths"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "stock_lots_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      stock_movements: {
        Row: {
          created_at: string
          created_by: string | null
          description: string | null
          id: string
          movement_type: string
          product_id: string
          quantity: number
          reference_id: string | null
          reference_type: string
          source_line_id: string | null
          unit: string | null
          warehouse_id: string | null
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          movement_type: string
          product_id: string
          quantity: number
          reference_id?: string | null
          reference_type: string
          source_line_id?: string | null
          unit?: string | null
          warehouse_id?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          movement_type?: string
          product_id?: string
          quantity?: number
          reference_id?: string | null
          reference_type?: string
          source_line_id?: string | null
          unit?: string | null
          warehouse_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "stock_movements_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "product_category_paths"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "stock_movements_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_movements_warehouse_id_fkey"
            columns: ["warehouse_id"]
            isOneToOne: false
            referencedRelation: "warehouses"
            referencedColumns: ["id"]
          },
        ]
      }
      stock_transfer_items: {
        Row: {
          barcode: string | null
          created_at: string
          id: string
          line_no: number | null
          offcut_id: string | null
          product_code: string | null
          product_id: string
          product_name: string | null
          quantity: number
          transfer_id: string
          unit: string | null
        }
        Insert: {
          barcode?: string | null
          created_at?: string
          id?: string
          line_no?: number | null
          offcut_id?: string | null
          product_code?: string | null
          product_id: string
          product_name?: string | null
          quantity?: number
          transfer_id: string
          unit?: string | null
        }
        Update: {
          barcode?: string | null
          created_at?: string
          id?: string
          line_no?: number | null
          offcut_id?: string | null
          product_code?: string | null
          product_id?: string
          product_name?: string | null
          quantity?: number
          transfer_id?: string
          unit?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "stock_transfer_items_offcut_id_fkey"
            columns: ["offcut_id"]
            isOneToOne: false
            referencedRelation: "polywood_pieces"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_transfer_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "product_category_paths"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "stock_transfer_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_transfer_items_transfer_id_fkey"
            columns: ["transfer_id"]
            isOneToOne: false
            referencedRelation: "stock_transfers"
            referencedColumns: ["id"]
          },
        ]
      }
      stock_transfers: {
        Row: {
          cancel_reason: string | null
          cancelled_at: string | null
          cancelled_by: string | null
          created_at: string
          created_by: string | null
          from_warehouse_id: string
          id: string
          idempotency_key: string | null
          notes: string | null
          reference_number: string
          status: string
          to_warehouse_id: string
          transfer_date: string
          updated_at: string
        }
        Insert: {
          cancel_reason?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          created_at?: string
          created_by?: string | null
          from_warehouse_id: string
          id?: string
          idempotency_key?: string | null
          notes?: string | null
          reference_number: string
          status?: string
          to_warehouse_id: string
          transfer_date?: string
          updated_at?: string
        }
        Update: {
          cancel_reason?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          created_at?: string
          created_by?: string | null
          from_warehouse_id?: string
          id?: string
          idempotency_key?: string | null
          notes?: string | null
          reference_number?: string
          status?: string
          to_warehouse_id?: string
          transfer_date?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "stock_transfers_from_warehouse_id_fkey"
            columns: ["from_warehouse_id"]
            isOneToOne: false
            referencedRelation: "warehouses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_transfers_to_warehouse_id_fkey"
            columns: ["to_warehouse_id"]
            isOneToOne: false
            referencedRelation: "warehouses"
            referencedColumns: ["id"]
          },
        ]
      }
      studio_fields: {
        Row: {
          active: boolean
          created_at: string
          created_by: string | null
          field_type: string
          help: string | null
          id: string
          label: string
          model_key: string
          name: string
          options: Json
          required: boolean
          sequence: number
          show_in_list: boolean
          updated_at: string
        }
        Insert: {
          active?: boolean
          created_at?: string
          created_by?: string | null
          field_type: string
          help?: string | null
          id?: string
          label: string
          model_key: string
          name: string
          options?: Json
          required?: boolean
          sequence?: number
          show_in_list?: boolean
          updated_at?: string
        }
        Update: {
          active?: boolean
          created_at?: string
          created_by?: string | null
          field_type?: string
          help?: string | null
          id?: string
          label?: string
          model_key?: string
          name?: string
          options?: Json
          required?: boolean
          sequence?: number
          show_in_list?: boolean
          updated_at?: string
        }
        Relationships: []
      }
      sub_categories: {
        Row: {
          category_id: string
          created_at: string
          id: string
          name: string
          slug: string
        }
        Insert: {
          category_id: string
          created_at?: string
          id?: string
          name: string
          slug: string
        }
        Update: {
          category_id?: string
          created_at?: string
          id?: string
          name?: string
          slug?: string
        }
        Relationships: [
          {
            foreignKeyName: "sub_categories_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "categories"
            referencedColumns: ["id"]
          },
        ]
      }
      supplier_delivery_ratings: {
        Row: {
          created_at: string
          delivery_speed_score: number
          id: string
          notes: string | null
          purchase_id: string | null
          quality_score: number
          supplier_id: string
        }
        Insert: {
          created_at?: string
          delivery_speed_score: number
          id?: string
          notes?: string | null
          purchase_id?: string | null
          quality_score: number
          supplier_id: string
        }
        Update: {
          created_at?: string
          delivery_speed_score?: number
          id?: string
          notes?: string | null
          purchase_id?: string | null
          quality_score?: number
          supplier_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "supplier_delivery_ratings_purchase_id_fkey"
            columns: ["purchase_id"]
            isOneToOne: true
            referencedRelation: "purchases"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "supplier_delivery_ratings_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id"]
          },
        ]
      }
      suppliers: {
        Row: {
          address: string | null
          balance: number | null
          code: string | null
          company_name: string | null
          created_at: string | null
          custom_fields: Json
          delivery_speed_score: number | null
          entity_type: string
          full_name: string
          id: string
          opening_balance: number
          phone: string | null
          quality_score: number | null
          rating_count: number
          voen: string | null
        }
        Insert: {
          address?: string | null
          balance?: number | null
          code?: string | null
          company_name?: string | null
          created_at?: string | null
          custom_fields?: Json
          delivery_speed_score?: number | null
          entity_type?: string
          full_name: string
          id?: string
          opening_balance?: number
          phone?: string | null
          quality_score?: number | null
          rating_count?: number
          voen?: string | null
        }
        Update: {
          address?: string | null
          balance?: number | null
          code?: string | null
          company_name?: string | null
          created_at?: string | null
          custom_fields?: Json
          delivery_speed_score?: number | null
          entity_type?: string
          full_name?: string
          id?: string
          opening_balance?: number
          phone?: string | null
          quality_score?: number | null
          rating_count?: number
          voen?: string | null
        }
        Relationships: []
      }
      system_settings: {
        Row: {
          key: string
          updated_at: string
          value: Json
        }
        Insert: {
          key: string
          updated_at?: string
          value?: Json
        }
        Update: {
          key?: string
          updated_at?: string
          value?: Json
        }
        Relationships: []
      }
      tenant_limits: {
        Row: {
          ai_monthly_limit_usd: number | null
          id: boolean
          max_users: number | null
          storage_limit_bytes: number | null
          synced_at: string | null
          updated_at: string
        }
        Insert: {
          ai_monthly_limit_usd?: number | null
          id?: boolean
          max_users?: number | null
          storage_limit_bytes?: number | null
          synced_at?: string | null
          updated_at?: string
        }
        Update: {
          ai_monthly_limit_usd?: number | null
          id?: boolean
          max_users?: number | null
          storage_limit_bytes?: number | null
          synced_at?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      tenant_modules: {
        Row: {
          enabled: boolean
          installed_at: string
          module_id: string
          updated_at: string
          version: string
        }
        Insert: {
          enabled?: boolean
          installed_at?: string
          module_id: string
          updated_at?: string
          version?: string
        }
        Update: {
          enabled?: boolean
          installed_at?: string
          module_id?: string
          updated_at?: string
          version?: string
        }
        Relationships: []
      }
      todo_checklist_items: {
        Row: {
          created_at: string
          done: boolean
          id: string
          label: string
          sequence: number
          task_id: string
        }
        Insert: {
          created_at?: string
          done?: boolean
          id?: string
          label: string
          sequence?: number
          task_id: string
        }
        Update: {
          created_at?: string
          done?: boolean
          id?: string
          label?: string
          sequence?: number
          task_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "todo_checklist_items_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "todo_tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      todo_stages: {
        Row: {
          code: string | null
          created_at: string
          folded: boolean
          id: string
          is_done: boolean
          name: string | null
          sequence: number
          user_id: string
        }
        Insert: {
          code?: string | null
          created_at?: string
          folded?: boolean
          id?: string
          is_done?: boolean
          name?: string | null
          sequence?: number
          user_id?: string
        }
        Update: {
          code?: string | null
          created_at?: string
          folded?: boolean
          id?: string
          is_done?: boolean
          name?: string | null
          sequence?: number
          user_id?: string
        }
        Relationships: []
      }
      todo_task_members: {
        Row: {
          added_by: string | null
          created_at: string
          sequence: number
          stage_id: string | null
          task_id: string
          user_id: string
        }
        Insert: {
          added_by?: string | null
          created_at?: string
          sequence?: number
          stage_id?: string | null
          task_id: string
          user_id: string
        }
        Update: {
          added_by?: string | null
          created_at?: string
          sequence?: number
          stage_id?: string | null
          task_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "todo_task_members_stage_id_fkey"
            columns: ["stage_id"]
            isOneToOne: false
            referencedRelation: "todo_stages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "todo_task_members_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "todo_tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      todo_tasks: {
        Row: {
          created_at: string
          created_by: string | null
          description: string | null
          done_at: string | null
          due_date: string | null
          id: string
          priority: number
          tags: string[]
          title: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          description?: string | null
          done_at?: string | null
          due_date?: string | null
          id?: string
          priority?: number
          tags?: string[]
          title: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          description?: string | null
          done_at?: string | null
          due_date?: string | null
          id?: string
          priority?: number
          tags?: string[]
          title?: string
          updated_at?: string
        }
        Relationships: []
      }
      transactions: {
        Row: {
          account_id: string | null
          amount: number
          amount_fc: number | null
          category: string | null
          category_id: string | null
          counterparty_id: string | null
          created_at: string | null
          created_by: string | null
          currency_code: string | null
          description: string | null
          id: string
          journal_entry_id: string | null
          notes: string | null
          production_order_id: string | null
          rate: number | null
          reference_id: string | null
          reference_type: string | null
          settled_amount: number | null
          source_id: string | null
          source_type: string | null
          transaction_date: string | null
          type: string
          unified_type: string | null
        }
        Insert: {
          account_id?: string | null
          amount: number
          amount_fc?: number | null
          category?: string | null
          category_id?: string | null
          counterparty_id?: string | null
          created_at?: string | null
          created_by?: string | null
          currency_code?: string | null
          description?: string | null
          id?: string
          journal_entry_id?: string | null
          notes?: string | null
          production_order_id?: string | null
          rate?: number | null
          reference_id?: string | null
          reference_type?: string | null
          settled_amount?: number | null
          source_id?: string | null
          source_type?: string | null
          transaction_date?: string | null
          type: string
          unified_type?: string | null
        }
        Update: {
          account_id?: string | null
          amount?: number
          amount_fc?: number | null
          category?: string | null
          category_id?: string | null
          counterparty_id?: string | null
          created_at?: string | null
          created_by?: string | null
          currency_code?: string | null
          description?: string | null
          id?: string
          journal_entry_id?: string | null
          notes?: string | null
          production_order_id?: string | null
          rate?: number | null
          reference_id?: string | null
          reference_type?: string | null
          settled_amount?: number | null
          source_id?: string | null
          source_type?: string | null
          transaction_date?: string | null
          type?: string
          unified_type?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "transactions_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transactions_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "financial_categories"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transactions_currency_code_fkey"
            columns: ["currency_code"]
            isOneToOne: false
            referencedRelation: "currencies"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "transactions_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "gl_orphaned_document_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transactions_journal_entry_id_fkey"
            columns: ["journal_entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transactions_production_order_id_fkey"
            columns: ["production_order_id"]
            isOneToOne: false
            referencedRelation: "production_orders"
            referencedColumns: ["id"]
          },
        ]
      }
      vat_settlements: {
        Row: {
          account_id: string | null
          amount: number
          cancel_journal_entry_id: string | null
          cancel_reason: string | null
          cancelled_at: string | null
          cancelled_by: string | null
          created_at: string
          created_by: string | null
          doc_date: string
          doc_no: string
          id: string
          idempotency_key: string | null
          journal_entry_id: string | null
          kind: string
          notes: string | null
          period_month: string
          status: string
          tx_id: string | null
        }
        Insert: {
          account_id?: string | null
          amount: number
          cancel_journal_entry_id?: string | null
          cancel_reason?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          created_at?: string
          created_by?: string | null
          doc_date: string
          doc_no: string
          id?: string
          idempotency_key?: string | null
          journal_entry_id?: string | null
          kind: string
          notes?: string | null
          period_month: string
          status?: string
          tx_id?: string | null
        }
        Update: {
          account_id?: string | null
          amount?: number
          cancel_journal_entry_id?: string | null
          cancel_reason?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          created_at?: string
          created_by?: string | null
          doc_date?: string
          doc_no?: string
          id?: string
          idempotency_key?: string | null
          journal_entry_id?: string | null
          kind?: string
          notes?: string | null
          period_month?: string
          status?: string
          tx_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "vat_settlements_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      view_favorites: {
        Row: {
          created_at: string
          id: string
          is_default: boolean
          name: string
          state: Json
          updated_at: string
          user_id: string
          view_key: string
        }
        Insert: {
          created_at?: string
          id?: string
          is_default?: boolean
          name: string
          state: Json
          updated_at?: string
          user_id?: string
          view_key: string
        }
        Update: {
          created_at?: string
          id?: string
          is_default?: boolean
          name?: string
          state?: Json
          updated_at?: string
          user_id?: string
          view_key?: string
        }
        Relationships: []
      }
      warehouse_slips: {
        Row: {
          approved_at: string | null
          approved_by: string | null
          created_at: string | null
          created_by: string | null
          delivery_due_at: string | null
          document_number: string | null
          id: string
          items: Json
          notes: string | null
          slip_number: string
          source_document_id: string | null
          source_document_no: string | null
          source_document_type: string | null
          source_id: string | null
          source_type: string | null
          status: Database["public"]["Enums"]["slip_status"] | null
          type: Database["public"]["Enums"]["slip_type"]
          warehouse_id: string | null
          warehouse_name: string | null
        }
        Insert: {
          approved_at?: string | null
          approved_by?: string | null
          created_at?: string | null
          created_by?: string | null
          delivery_due_at?: string | null
          document_number?: string | null
          id?: string
          items: Json
          notes?: string | null
          slip_number: string
          source_document_id?: string | null
          source_document_no?: string | null
          source_document_type?: string | null
          source_id?: string | null
          source_type?: string | null
          status?: Database["public"]["Enums"]["slip_status"] | null
          type: Database["public"]["Enums"]["slip_type"]
          warehouse_id?: string | null
          warehouse_name?: string | null
        }
        Update: {
          approved_at?: string | null
          approved_by?: string | null
          created_at?: string | null
          created_by?: string | null
          delivery_due_at?: string | null
          document_number?: string | null
          id?: string
          items?: Json
          notes?: string | null
          slip_number?: string
          source_document_id?: string | null
          source_document_no?: string | null
          source_document_type?: string | null
          source_id?: string | null
          source_type?: string | null
          status?: Database["public"]["Enums"]["slip_status"] | null
          type?: Database["public"]["Enums"]["slip_type"]
          warehouse_id?: string | null
          warehouse_name?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "warehouse_slips_approved_by_fkey"
            columns: ["approved_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "warehouse_slips_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      warehouse_stocks: {
        Row: {
          current_stock: number
          id: string
          min_stock_level: number
          piece_lengths: Json | null
          product_id: string
          updated_at: string
          warehouse_id: string | null
        }
        Insert: {
          current_stock?: number
          id?: string
          min_stock_level?: number
          piece_lengths?: Json | null
          product_id: string
          updated_at?: string
          warehouse_id?: string | null
        }
        Update: {
          current_stock?: number
          id?: string
          min_stock_level?: number
          piece_lengths?: Json | null
          product_id?: string
          updated_at?: string
          warehouse_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "warehouse_stocks_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "product_category_paths"
            referencedColumns: ["product_id"]
          },
          {
            foreignKeyName: "warehouse_stocks_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "warehouse_stocks_warehouse_id_fkey"
            columns: ["warehouse_id"]
            isOneToOne: false
            referencedRelation: "warehouses"
            referencedColumns: ["id"]
          },
        ]
      }
      warehouses: {
        Row: {
          code: string
          created_at: string | null
          department_id: string | null
          id: string
          is_default: boolean | null
          is_polywood: boolean | null
          location: string | null
          name: string
          warehouse_type: string | null
        }
        Insert: {
          code: string
          created_at?: string | null
          department_id?: string | null
          id?: string
          is_default?: boolean | null
          is_polywood?: boolean | null
          location?: string | null
          name: string
          warehouse_type?: string | null
        }
        Update: {
          code?: string
          created_at?: string | null
          department_id?: string | null
          id?: string
          is_default?: boolean | null
          is_polywood?: boolean | null
          location?: string | null
          name?: string
          warehouse_type?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "warehouses_department_id_fkey"
            columns: ["department_id"]
            isOneToOne: false
            referencedRelation: "employee_departments"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      gl_accounts: {
        Row: {
          code: string | null
          id: string | null
          is_active: boolean | null
          name: string | null
          type: string | null
        }
        Insert: {
          code?: string | null
          id?: string | null
          is_active?: boolean | null
          name?: string | null
          type?: never
        }
        Update: {
          code?: string | null
          id?: string | null
          is_active?: boolean | null
          name?: string | null
          type?: never
        }
        Relationships: []
      }
      gl_orphaned_document_entries: {
        Row: {
          document_id: string | null
          entry_date: string | null
          entry_no: string | null
          id: string | null
          memo: string | null
          source_type: string | null
          total_debit: number | null
        }
        Insert: {
          document_id?: never
          entry_date?: string | null
          entry_no?: string | null
          id?: string | null
          memo?: string | null
          source_type?: string | null
          total_debit?: never
        }
        Update: {
          document_id?: never
          entry_date?: string | null
          entry_no?: string | null
          id?: string | null
          memo?: string | null
          source_type?: string | null
          total_debit?: never
        }
        Relationships: []
      }
      journal_lines: {
        Row: {
          account_id: string | null
          credit: number | null
          debit: number | null
          entry_id: string | null
          id: string | null
          partner_id: string | null
        }
        Insert: {
          account_id?: string | null
          credit?: number | null
          debit?: number | null
          entry_id?: string | null
          id?: string | null
          partner_id?: string | null
        }
        Update: {
          account_id?: string | null
          credit?: number | null
          debit?: number | null
          entry_id?: string | null
          id?: string | null
          partner_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "journal_entry_lines_coa_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "chart_of_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "journal_entry_lines_coa_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "gl_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "journal_entry_lines_journal_entry_id_fkey"
            columns: ["entry_id"]
            isOneToOne: false
            referencedRelation: "gl_orphaned_document_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "journal_entry_lines_journal_entry_id_fkey"
            columns: ["entry_id"]
            isOneToOne: false
            referencedRelation: "journal_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "journal_entry_lines_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
        ]
      }
      partner_ledger_movements: {
        Row: {
          amount_fc: number | null
          created_at: string | null
          created_by: string | null
          credit: number | null
          currency_code: string | null
          debit: number | null
          description: string | null
          doc_no: string | null
          due_date: string | null
          entry_date: string | null
          partner_id: string | null
          rate: number | null
          side: string | null
          source_id: string | null
          source_type: string | null
        }
        Relationships: []
      }
      product_category_paths: {
        Row: {
          category_name: string | null
          product_id: string | null
          subcategory_name: string | null
        }
        Relationships: []
      }
    }
    Functions: {
      _apply_table_rls:
        | {
            Args: {
              delete_perm: string
              insert_perm: string
              p_table: string
              update_perm: string
              view_perm: string
            }
            Returns: undefined
          }
        | {
            Args: {
              manage_perm?: string
              read_perm?: string
              target_table: unknown
              write_perm?: string
            }
            Returns: undefined
          }
      _assert_revaluation_date: { Args: { p_date: string }; Returns: undefined }
      _assistant_memory_can_read: {
        Args: { p_scope: string }
        Returns: boolean
      }
      _assistant_memory_is_admin: { Args: never; Returns: boolean }
      _assistant_memory_partner_of: {
        Args: { p_record_id: string; p_record_type: string }
        Returns: string
      }
      _assistant_proposal_permission: {
        Args: { p_kind: string }
        Returns: string
      }
      _assistant_watch_allowed: {
        Args: { p_permission: string }
        Returns: boolean
      }
      _baku_day: { Args: { p_ts: string }; Returns: string }
      _budget_actuals: {
        Args: { p_department: string; p_year: number }
        Returns: {
          amount: number
          coa_id: string
          month: number
          section: string
        }[]
      }
      _budget_any_access: { Args: never; Returns: boolean }
      _budget_can_approve: { Args: never; Returns: boolean }
      _budget_can_edit_unit: {
        Args: { p_department: string }
        Returns: boolean
      }
      _budget_can_manage: { Args: never; Returns: boolean }
      _budget_can_view_unit: {
        Args: { p_department: string }
        Returns: boolean
      }
      _budget_categories: {
        Args: { p_revenue: boolean }
        Returns: {
          coa_id: string
          code: string
          name: string
          section: string
          sort_order: number
        }[]
      }
      _budget_head_units: { Args: never; Returns: string[] }
      _budget_is_server: { Args: never; Returns: boolean }
      _budget_lock_request: {
        Args: { p_request: string }
        Returns: {
          cycle_id: string
          cycle_status: string
          department_id: string
          id: string
          revenue_targets: boolean
          status: string
        }[]
      }
      _budget_log: {
        Args: {
          p_action: string
          p_cycle: string
          p_new_status: string
          p_new_total: number
          p_old_status: string
          p_old_total: number
          p_reason: string
          p_request: string
        }
        Returns: undefined
      }
      _budget_request_total: {
        Args: { p_request: string; p_revenue?: boolean }
        Returns: number
      }
      _budget_sum: { Args: { p_amounts: number[] }; Returns: number }
      _cancel_owner_transaction_1c: {
        Args: { p_id: string; p_reason: string }
        Returns: Json
      }
      _cash_events: {
        Args: { p_account_id: string }
        Returns: {
          amount: number
          ev_key: string
          ts: string
        }[]
      }
      _cash_short: {
        Args: { p_account: string; p_azn: number; p_fc: number }
        Returns: boolean
      }
      _cash_timeline_violations: {
        Args: { p_moves: Json }
        Returns: {
          account_id: string
          at: string
          balance: number
          shortfall: number
        }[]
      }
      _cash_transfer_allowed_accounts: { Args: never; Returns: Json }
      _cc_assign_allowed: { Args: never; Returns: boolean }
      _cc_assign_run: {
        Args: {
          p_department: string
          p_docs: Json
          p_overwrite: boolean
          p_project: string
          p_split_rule: string
        }
        Returns: Json
      }
      _cc_can_manage: { Args: never; Returns: boolean }
      _cc_can_view: { Args: never; Returns: boolean }
      _cc_doc_index: {
        Args: never
        Returns: {
          doc_date: string
          doc_id: string
          doc_no: string
          employee_id: string
          employee_name: string
          entry_id: string
          head_department_id: string
          head_project_id: string
          head_split_rule_id: string
          kind: string
          partner_id: string
          partner_name: string
          sugg_department_id: string
          sugg_source: string
          sugg_split_rule_id: string
          warehouse_id: string
          warehouse_name: string
        }[]
      }
      _cc_document_dims: {
        Args: { p_doc_id: string; p_doc_type: string }
        Returns: Record<string, unknown>
      }
      _cc_employee_department: {
        Args: { p_employee: string; p_on: string }
        Returns: string
      }
      _cc_is_pnl_account: { Args: { p_coa: string }; Returns: boolean }
      _cc_pl_lines: {
        Args: {
          p_end: string
          p_project: string
          p_start: string
          p_unit: string
        }
        Returns: {
          amount: number
          coa_code: string
          coa_id: string
          coa_name: string
          credit: number
          debit: number
          department_id: string
          entry_id: string
          line_id: string
          project_id: string
          section: string
        }[]
      }
      _cc_pl_scope: { Args: never; Returns: string[] }
      _cc_pl_section: {
        Args: { p_account_type: string; p_code: string }
        Returns: string
      }
      _cc_stamp_entry: {
        Args: {
          p_department: string
          p_entry: string
          p_project: string
          p_split_rule: string
        }
        Returns: number
      }
      _cc_stamp_new_entry: {
        Args: {
          p_doc_id: string
          p_doc_type: string
          p_entry: string
          p_payload: Json
        }
        Returns: undefined
      }
      _coa_is_subaccount: {
        Args: { p_code: string; p_is_group: boolean }
        Returns: boolean
      }
      _coa_names: { Args: { p_names: Json }; Returns: Json }
      _coa_national_apply: { Args: never; Returns: string }
      _coa_next_subaccount_code: { Args: { p_parent: string }; Returns: string }
      _coa_settings_allowed: { Args: never; Returns: boolean }
      _coa_settings_check: { Args: never; Returns: undefined }
      _consignment_unsell: { Args: { p_sale_id: string }; Returns: undefined }
      _currency_rate: {
        Args: { p_currency: string; p_date: string }
        Returns: number
      }
      _cut_rectangles: {
        Args: { p_l: number; p_side_l: number; p_side_w: number; p_w: number }
        Returns: Json
      }
      _date_change_chatter_target: {
        Args: { p_document_id: string; p_document_type: string }
        Returns: {
          res_id: string
          res_model: string
        }[]
      }
      _date_change_extra_blockers: {
        Args: {
          p_document_id: string
          p_document_type: string
          p_new: string
          p_old: string
          p_options: Json
        }
        Returns: Json
      }
      _date_change_extra_warnings: {
        Args: {
          p_document_id: string
          p_document_type: string
          p_new: string
          p_old: string
        }
        Returns: Json
      }
      _date_change_header: {
        Args: { p_document_id: string; p_document_type: string }
        Returns: {
          doc_date: string
          label: string
          posted: boolean
          status: string
        }[]
      }
      _date_change_lock: {
        Args: { p_document_id: string; p_document_type: string }
        Returns: boolean
      }
      _date_change_payment_entry: {
        Args: {
          p_account: string
          p_amount: number
          p_new: string
          p_old: string
          p_payments: Json
        }
        Returns: Json
      }
      _date_change_payments_json: {
        Args: {
          p_move: boolean
          p_new: string
          p_old: string
          p_payments: Json
        }
        Returns: Json
      }
      _date_change_rows: {
        Args: {
          p_document_id: string
          p_document_type: string
          p_new_date: string
          p_options?: Json
        }
        Returns: {
          col: string
          grp: string
          new_ts: string
          old_ts: string
          row_id: string
          tbl: string
        }[]
      }
      _date_change_set_header: {
        Args: {
          p_document_id: string
          p_document_type: string
          p_moved: Json
          p_new: string
          p_old: string
          p_options: Json
        }
        Returns: undefined
      }
      _date_change_stock_moves: {
        Args: {
          p_document_id: string
          p_document_type: string
          p_new_date: string
        }
        Returns: Json
      }
      _date_change_ts: {
        Args: { p_new: string; p_ts: string }
        Returns: string
      }
      _document_booking_rate: {
        Args: {
          p_currency: string
          p_rate: number
          p_total: number
          p_total_fc: number
        }
        Returns: number
      }
      _document_rate: {
        Args: { p_currency: string; p_rate: number }
        Returns: number
      }
      _document_total_fc: {
        Args: {
          p_currency: string
          p_lines: number
          p_rate: number
          p_sent: string
          p_total: number
        }
        Returns: number
      }
      _expense_account_amount: {
        Args: {
          p_account: string
          p_azn: number
          p_currency: string
          p_date: string
          p_doc_rate: number
          p_rate: number
          p_total_fc: number
        }
        Returns: {
          amount_fc: number
          rate: number
        }[]
      }
      _fc_check: {
        Args: { p_account: string; p_azn: number; p_fc: number; p_rate: number }
        Returns: string
      }
      _fifo_consume_for_document: {
        Args: {
          p_fallback_cost: number
          p_product_id: string
          p_quantity: number
          p_source_id: string
          p_source_type: string
        }
        Returns: number
      }
      _founder_gl_net: {
        Args: { p_owner: string; p_role: string }
        Returns: number
      }
      _founder_vat_rate: { Args: never; Returns: number }
      _gl_partner_for_source: {
        Args: { p_source_id: string; p_source_type: string }
        Returns: string
      }
      _gl_partner_tag: {
        Args: { p_coa_code: string; p_partner: string }
        Returns: Json
      }
      _guard_authorize: { Args: never; Returns: undefined }
      _guard_details_hash: {
        Args: { p_amount: number; p_details: Json }
        Returns: string
      }
      _guard_doc_no_key: { Args: { p_no: string }; Returns: string }
      _guard_expense_exists: { Args: { p_id: string }; Returns: boolean }
      _guard_is_admin: { Args: never; Returns: boolean }
      _guard_main_entry_types: { Args: { p_doc: string }; Returns: string[] }
      _guard_num: {
        Args: { p_default: number; p_key: string; p_params: Json }
        Returns: number
      }
      _guard_product_cards: { Args: { p_ids: string[] }; Returns: Json }
      _guard_schedule_settings: { Args: never; Returns: Json }
      _guard_today: { Args: never; Returns: string }
      _guard_tx_signed: {
        Args: { p_amount: number; p_type: string }
        Returns: number
      }
      _imports_advance_post: {
        Args: {
          p_date: string
          p_description: string
          p_doc_type: string
          p_label: string
          p_prepayment: string
          p_shipment: Database["public"]["Tables"]["import_shipments"]["Row"]
          p_splits: Json
          p_supplier: string
        }
        Returns: string
      }
      _imports_cash_coa: { Args: { p_account_id: string }; Returns: string }
      _imports_cash_out: {
        Args: {
          p_account_id: string
          p_amount: number
          p_note: string
          p_reference_id: string
          p_reference_type: string
          p_shipment_id: string
        }
        Returns: string
      }
      _imports_cost_from_json: {
        Args: { p_cost: Json; p_shipment_id: string; p_status: string }
        Returns: {
          added_at_status: string
          amount: number
          amount_typed: boolean
          cash_account_id: string | null
          cost_type: string
          created_at: string
          created_by: string | null
          currency_code: string
          description: string | null
          id: string
          is_capitalized: boolean
          is_estimate: boolean
          paid_now: boolean
          partner_id: string | null
          party_id: string | null
          position: number
          rate_to_azn: number
          shipment_id: string
          split_method: string
          vat_amount_azn: number
        }
        SetofOptions: {
          from: "*"
          to: "import_cost_lines"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      _imports_cost_lines: {
        Args: {
          p_amount: number
          p_cost: Database["public"]["Tables"]["import_cost_lines"]["Row"]
          p_date: string
          p_shipment: Database["public"]["Tables"]["import_shipments"]["Row"]
          p_splits: Json
          p_vat: number
        }
        Returns: Json
      }
      _imports_cost_total_fc: {
        Args: {
          p_cost: Database["public"]["Tables"]["import_cost_lines"]["Row"]
        }
        Returns: number
      }
      _imports_event_date: { Args: never; Returns: string }
      _imports_line: {
        Args: {
          p_amount: number
          p_cash_account?: string
          p_code: string
          p_memo: string
          p_partner?: string
        }
        Returns: Json
      }
      _imports_line_landed: { Args: { p_line_id: string }; Returns: number }
      _imports_line_received: {
        Args: { p_line_id: string }
        Returns: Record<string, unknown>
      }
      _imports_log_event: {
        Args: {
          p_data?: Json
          p_date: string
          p_kind: string
          p_note?: string
          p_shipment: string
        }
        Returns: string
      }
      _imports_op_get: { Args: { p_key: string }; Returns: Json }
      _imports_op_put: {
        Args: {
          p_key: string
          p_kind: string
          p_result: Json
          p_shipment: string
        }
        Returns: Json
      }
      _imports_payment_method: {
        Args: { p_account_id: string; p_method: string }
        Returns: string
      }
      _imports_require: { Args: { p_action: string }; Returns: undefined }
      _imports_set_allocations: {
        Args: {
          p_allocations: Json
          p_cost: Database["public"]["Tables"]["import_cost_lines"]["Row"]
        }
        Returns: undefined
      }
      _imports_splits_total: { Args: { p_splits: Json }; Returns: number }
      _imports_true_up: {
        Args: {
          p_cost_line_id: string
          p_key: string
          p_memo: string
          p_shipment_id: string
        }
        Returns: string
      }
      _inventory_count_actor_is_admin: {
        Args: { p_actor: string }
        Returns: boolean
      }
      _inventory_count_authorize: {
        Args: { p_permission: string }
        Returns: undefined
      }
      _inventory_count_employee_active: {
        Args: { p_status: string }
        Returns: boolean
      }
      _inventory_count_fifo: {
        Args: {
          p_count_id: string
          p_delta: number
          p_product_id: string
          p_ref: string
          p_unit_cost: number
        }
        Returns: number
      }
      _inventory_count_lock: {
        Args: { p_count_id: string; p_status: string[] }
        Returns: {
          book_as_of: string | null
          category_name: string | null
          count_date: string
          counted_count: number
          created_at: string
          created_by: string | null
          created_by_name: string | null
          document_number: string
          id: string
          journal_entry_id: string | null
          line_count: number
          notes: string | null
          post_revision: number
          posted_at: string | null
          posted_by: string | null
          responsible_name: string | null
          started_at: string | null
          status: string
          subcategory_name: string | null
          submitted_at: string | null
          total_shortage_value: number
          total_surplus_value: number
          total_variance_value: number
          unpost_reason: string | null
          unposted_at: string | null
          unposted_by: string | null
          updated_at: string
          warehouse_id: string
          warehouse_name: string | null
        }
        SetofOptions: {
          from: "*"
          to: "inventory_counts"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      _inventory_count_log: {
        Args: {
          p_action: string
          p_actor: string
          p_body: string
          p_count_id: string
          p_details?: Json
        }
        Returns: undefined
      }
      _inventory_count_set_stock: {
        Args: {
          p_delta: number
          p_new_qty: number
          p_piece_lengths?: Json
          p_product_id: string
          p_warehouse_id: string
        }
        Returns: undefined
      }
      _inventory_writeoff_apply: {
        Args: {
          p_doc_no: string
          p_id: string
          p_items: Json
          p_warehouse_id: string
        }
        Returns: undefined
      }
      _inventory_writeoff_lines: { Args: { p_payload: Json }; Returns: Json }
      _invoice_amendment_log: {
        Args: {
          p_document_id: string
          p_document_type: string
          p_new: Json
          p_old: Json
          p_reason: string
          p_revision: number
        }
        Returns: undefined
      }
      _invoice_payments_before: {
        Args: { p_date: string; p_document_id: string; p_source_type: string }
        Returns: string
      }
      _is_document_cash_row: {
        Args: {
          p_document_id: string
          p_tx: Database["public"]["Tables"]["transactions"]["Row"]
          p_type: string
        }
        Returns: boolean
      }
      _is_storno_pair: {
        Args: { p_tx: Database["public"]["Tables"]["transactions"]["Row"] }
        Returns: boolean
      }
      _line_rate: {
        Args: { p_currency: string; p_rate: number }
        Returns: number
      }
      _line_stock_actual: {
        Args: {
          p_actual: string
          p_product_id: string
          p_quantity: number
          p_side: string
          p_unit: string
        }
        Returns: number
      }
      _line_stock_quantity: {
        Args: {
          p_product_id: string
          p_quantity: number
          p_side: string
          p_unit: string
        }
        Returns: number
      }
      _line_unit_factor: {
        Args: { p_product_id: string; p_side: string; p_unit: string }
        Returns: number
      }
      _lot_alert: {
        Args: { p_code: string; p_lot?: string; p_message: string }
        Returns: undefined
      }
      _lot_apply: {
        Args: {
          p_delta: number
          p_kind?: string
          p_lot?: string
          p_pick?: string
          p_product: string
          p_wh: string
        }
        Returns: Json
      }
      _lot_backfill: { Args: never; Returns: Json }
      _lot_check_choice: {
        Args: {
          p_lots: Json
          p_product: string
          p_qty: number
          p_user?: string
          p_wh: string
        }
        Returns: Json
      }
      _lot_create: { Args: { p: Json; p_product: string }; Returns: string }
      _lot_ctx: { Args: never; Returns: Json }
      _lot_ctx_for: { Args: { p_product: string }; Returns: Json }
      _lot_date: { Args: { p: string }; Returns: string }
      _lot_date_change_rows: {
        Args: {
          p_doc_id: string
          p_doc_type: string
          p_new: string
          p_old: string
        }
        Returns: {
          col: string
          new_ts: string
          old_ts: string
          row_id: string
          tbl: string
        }[]
      }
      _lot_doc_open: {
        Args: {
          p_kinds: string[]
          p_latest_first?: boolean
          p_link_kinds: string[]
          p_product: string
          p_ref: Json
          p_sign: number
        }
        Returns: {
          lot_id: string
          movement_id: string
          open_qty: number
          warehouse_id: string
        }[]
      }
      _lot_for_inbound_line: {
        Args: { p_doc: Json; p_fields: Json; p_product: string; p_qty: number }
        Returns: string
      }
      _lot_inbound_fields: {
        Args: { p: Json; p_product: string }
        Returns: Json
      }
      _lot_link_batch: {
        Args: {
          p_batch: string
          p_doc_id: string
          p_doc_type: string
          p_product: string
        }
        Returns: undefined
      }
      _lot_mismatches: {
        Args: never
        Returns: {
          lot_qty: number
          product_id: string
          stock_qty: number
          warehouse_id: string
        }[]
      }
      _lot_new: {
        Args: { p_ctx: Json; p_product: string; p_qty: number }
        Returns: string
      }
      _lot_origin_for: { Args: { p_doc_type: string }; Returns: string }
      _lot_partner_return_lots: {
        Args: { p_partner: string; p_product: string; p_qty: number }
        Returns: Json
      }
      _lot_post: {
        Args: {
          p_ctx: Json
          p_date?: string
          p_delta: number
          p_kind: string
          p_lot: string
          p_pick: string
          p_product: string
          p_reverses?: string
          p_wh: string
        }
        Returns: number
      }
      _lot_purchase_ctx: {
        Args: { p_product: string; p_purchase_id: string; p_qty: number }
        Returns: Json
      }
      _lot_resolve_named: {
        Args: { p_lot_no: string; p_product: string }
        Returns: string
      }
      _lot_timeline_violations: {
        Args: {
          p_doc_id: string
          p_doc_type: string
          p_new: string
          p_old: string
        }
        Returns: {
          at: string
          balance: number
          lot_id: string
          shortfall: number
          warehouse_id: string
        }[]
      }
      _lot_unassigned: { Args: { p_product: string }; Returns: string }
      _lot_uuid: { Args: { p: string }; Returns: string }
      _lot_wh: { Args: { p_warehouse: string }; Returns: string }
      _lots_can_user: {
        Args: { p_action: string; p_user: string }
        Returns: boolean
      }
      _opening_balance_authorize: { Args: never; Returns: undefined }
      _org_end_employee: {
        Args: { p_employee: string; p_from: string }
        Returns: Json
      }
      _org_head_position: {
        Args: { p_department: string; p_title?: string }
        Returns: string
      }
      _org_run_change: {
        Args: {
          p_actor: string
          p_basis: string
          p_change_id?: string
          p_effective_date: string
          p_payload: Json
          p_type: string
        }
        Returns: Json
      }
      _owner_loan_outstanding: { Args: { p_owner: string }; Returns: number }
      _partner_ledger_authorize: { Args: never; Returns: undefined }
      _partner_ledger_day: { Args: { p_ts: string }; Returns: string }
      _partner_ledger_doc_live: { Args: { p_status: string }; Returns: boolean }
      _partner_ledger_partner: {
        Args: { p_customer_id: string; p_supplier_id: string }
        Returns: string
      }
      _partner_ledger_production_order: {
        Args: { p_order_id: string }
        Returns: Record<string, unknown>
      }
      _partner_open_items: {
        Args: { p_as_of: string; p_partner_id?: string }
        Returns: {
          amount: number
          created_by: string
          currency_code: string
          doc_id: string
          doc_kind: string
          doc_no: string
          due_date: string
          item_date: string
          item_key: string
          kind: string
          partner_id: string
          remaining: number
          remaining_fc: number
          salesperson_id: string
          side: string
        }[]
      }
      _partner_report_facts: {
        Args: { p_as_of: string }
        Returns: {
          advance_payable: number
          advance_receivable: number
          credit_limit: number
          currencies: string[]
          is_customer: boolean
          is_deleted: boolean
          is_supplier: boolean
          last_payment_amount: number
          last_payment_date: string
          net: number
          oldest_pay_days: number
          oldest_rec_days: number
          open_pay_count: number
          open_rec_count: number
          overdue_payable: number
          overdue_receivable: number
          partner_id: string
          partner_name: string
          payable: number
          payment_terms_days: number
          people: string[]
          phone: string
          receivable: number
          voen: string
        }[]
      }
      _partner_report_match: {
        Args: {
          p_balance: number
          p_currencies: string[]
          p_filters: Json
          p_is_customer: boolean
          p_is_supplier: boolean
          p_name: string
          p_overdue: number
          p_people: string[]
          p_phone: string
          p_used_pct: number
          p_voen: string
        }
        Returns: boolean
      }
      _party_apply_identity: { Args: { p_partner: string }; Returns: number }
      _party_balance_access: {
        Args: never
        Returns: {
          see_payable: boolean
          see_receivable: boolean
        }[]
      }
      _party_create_consignee: {
        Args: {
          p_address: string
          p_company: string
          p_name: string
          p_phone: string
          p_voen: string
        }
        Returns: string
      }
      _party_desired_identity: {
        Args: { p_partner: string }
        Returns: {
          col: string
          conflict: string
          val: Json
        }[]
      }
      _party_document_columns: {
        Args: never
        Returns: {
          dst: string
          role: string
          src: string
          tbl: string
        }[]
      }
      _party_for_consignee: {
        Args: { p_customer_id: string; p_voen: string }
        Returns: Record<string, unknown>
      }
      _party_for_document: {
        Args: { p_id: string; p_role: string }
        Returns: string
      }
      _party_move_refs: {
        Args: {
          p_apply: boolean
          p_from: string
          p_kind: string
          p_run: string
          p_to: string
        }
        Returns: {
          col: string
          n: number
          tbl: string
        }[]
      }
      _party_ref_columns: {
        Args: { p_kind: string }
        Returns: {
          col: string
          tbl: string
        }[]
      }
      _party_role_permission: { Args: { p_role: string }; Returns: boolean }
      _party_set: {
        Args: {
          p_col: string
          p_id: string
          p_run: string
          p_table: string
          p_value: Json
        }
        Returns: undefined
      }
      _payment_lines: { Args: { p_lines: Json }; Returns: Json }
      _post_cash_fc: {
        Args: {
          p_account_id: string
          p_category: string
          p_fc: number
          p_notes: string
          p_rate: number
          p_source_id?: string
          p_source_type?: string
          p_type: string
        }
        Returns: string
      }
      _post_owner_transaction_1c: { Args: { p_payload: Json }; Returns: Json }
      _post_payment_lines: {
        Args: {
          p_category: string
          p_direction: string
          p_idempotency: string
          p_lines: Json
          p_notes: string
          p_source_id: string
          p_source_type: string
        }
        Returns: Json
      }
      _post_revaluation: {
        Args: { p_date: string; p_expected: number }
        Returns: Json
      }
      _product_is_kit: { Args: { p_product_id: string }; Returns: boolean }
      _purchase_expense_totals: {
        Args: { p_expenses: Json }
        Returns: {
          paid: number
          total: number
        }[]
      }
      _purchase_layer_unit_cost: {
        Args: {
          p_expenses: number
          p_items_value: number
          p_qty: number
          p_value: number
        }
        Returns: number
      }
      _require_any_permission: {
        Args: { p_permissions: string[] }
        Returns: undefined
      }
      _revaluation_admin: { Args: never; Returns: undefined }
      _revaluation_rows: {
        Args: { p_date: string }
        Returns: {
          account_id: string
          account_name: string
          azn_after: number
          azn_before: number
          balance_fc: number
          currency_code: string
          difference: number
          rate: number
          rate_date: string
          state: string
        }[]
      }
      _reverse_purchase_invoice_posting: {
        Args: {
          p_keep_cash?: boolean
          p_label: string
          p_purchase_id: string
          p_reason: string
        }
        Returns: Json
      }
      _reverse_sales_invoice_posting: {
        Args: {
          p_keep_cash?: boolean
          p_label: string
          p_reason: string
          p_sale_id: string
        }
        Returns: Json
      }
      _rollback_area_cut: {
        Args: { p_sale_item_id: string; p_step: Json }
        Returns: undefined
      }
      _sale_cut_scrap_doc: {
        Args: { p_qty: number; p_sale_item_id: string }
        Returns: string
      }
      _sale_cut_scrap_undo: { Args: { p_doc: string }; Returns: undefined }
      _sale_is_consignment: { Args: { p_sale_id: string }; Returns: boolean }
      _sale_item_parts: {
        Args: { p_sale_item_id: string }
        Returns: {
          kit_name: string
          product_id: string
          product_name: string
          quantity: number
          unit: string
          warehouse_id: string
        }[]
      }
      _sale_polywood_line_cogs: {
        Args: { p_sale_item_id: string }
        Returns: number
      }
      _sale_polywood_line_metres: {
        Args: { p_sale_item_id: string }
        Returns: number
      }
      _sale_snapshot_components: {
        Args: { p_sale_id: string }
        Returns: number
      }
      _settle_payment_lines: {
        Args: {
          p_booking_rate: number
          p_currency: string
          p_lines: Json
          p_open: number
        }
        Returns: Json
      }
      _stock_demand_add: {
        Args: {
          p_demand: Json
          p_product_id: string
          p_quantity: number
          p_warehouse_id: string
        }
        Returns: Json
      }
      _stock_events: {
        Args: { p_product_id: string; p_warehouse_id: string }
        Returns: {
          ev_key: string
          qty: number
          ts: string
        }[]
      }
      _stock_integrity_authorize: { Args: never; Returns: undefined }
      _stock_move_doc: {
        Args: {
          p_delta: number
          p_product_id: string
          p_strict?: boolean
          p_warehouse_id: string
        }
        Returns: number
      }
      _stock_parts: {
        Args: { p_product_id: string; p_quantity: number }
        Returns: {
          kit_name: string
          product_id: string
          product_name: string
          quantity: number
          unit: string
        }[]
      }
      _stock_row_for: {
        Args: { p_product_id: string; p_warehouse_id: string }
        Returns: string
      }
      _stock_sync_polywood_rows: {
        Args: { p_product_id: string }
        Returns: undefined
      }
      _stock_timeline_violations: {
        Args: { p_moves: Json }
        Returns: {
          at: string
          balance: number
          product_id: string
          shortfall: number
          warehouse_id: string
        }[]
      }
      _stock_transfer_negative_at: {
        Args: { p_from: string; p_product: string; p_warehouse: string }
        Returns: {
          at: string
          shortfall: number
        }[]
      }
      _unit_key: { Args: { p_unit: string }; Returns: string }
      _vat_gl_net_purchase_layers: {
        Args: { p_purchase_id: string; p_vat: number }
        Returns: undefined
      }
      _vat_gl_purchase_vat: {
        Args: { p_purchase_id: string; p_total: number }
        Returns: number
      }
      _vat_gl_sale_vat: {
        Args: { p_sale_id: string; p_total: number }
        Returns: number
      }
      _vat_month_rows: {
        Args: { p_from: string; p_to: string }
        Returns: {
          input_vat: number
          month: string
          offsets: number
          open_payable: number
          open_receivable: number
          output_vat: number
          paid_to_budget: number
        }[]
      }
      _vat_settlement_check: { Args: never; Returns: undefined }
      _vat_unified_company_rate: { Args: never; Returns: number }
      _vat_unified_price_includes_vat: { Args: never; Returns: boolean }
      _vat_unified_purchase_apply: {
        Args: { p_header: Json; p_items: Json; p_purchase_id: string }
        Returns: undefined
      }
      _vat_unified_purchase_price_includes_vat: {
        Args: never
        Returns: boolean
      }
      _vat_unified_sale_apply: {
        Args: { p_header: Json; p_sale_id: string }
        Returns: undefined
      }
      _vat_unified_vat_of: {
        Args: { p_amount: number; p_inclusive: boolean; p_rate: number }
        Returns: number
      }
      _writeoff_pieces_back: { Args: { p_doc: string }; Returns: undefined }
      _writeoff_pieces_out: {
        Args: {
          p_doc: string
          p_doc_no: string
          p_item: Json
          p_warehouse: string
        }
        Returns: undefined
      }
      _writeoff_post_cost: {
        Args: {
          p_date: string
          p_doc: string
          p_doc_no: string
          p_product: string
          p_qty: number
        }
        Returns: number
      }
      _writeoff_undo_cost: {
        Args: { p_doc: string; p_reason: string }
        Returns: undefined
      }
      add_import_cost: {
        Args: {
          p_cost: Json
          p_date?: string
          p_idempotency_key?: string
          p_shipment_id: string
          p_splits?: Json
        }
        Returns: Json
      }
      adjust_warehouse_stock: {
        Args: { p_delta: number; p_product_id: string; p_warehouse_id: string }
        Returns: number
      }
      amend_posted_purchase_invoice: {
        Args: { p_payload: Json; p_purchase_id: string; p_reason: string }
        Returns: Json
      }
      amend_posted_sales_invoice: {
        Args: { p_payload: Json; p_reason: string; p_sale_id: string }
        Returns: Json
      }
      apply_document_additional_expenses: {
        Args: {
          p_doc_ref: string
          p_expenses: Json
          p_source_id: string
          p_source_type: string
        }
        Returns: number
      }
      apply_document_date_change: {
        Args: {
          p_acknowledged_warnings?: string[]
          p_document_id: string
          p_document_type: string
          p_new_date: string
          p_options?: Json
          p_reason: string
        }
        Returns: Json
      }
      apply_late_import_cost: {
        Args: { p_cost_line_id: string; p_idempotency_key?: string }
        Returns: Json
      }
      apply_sale_stock_decrement: {
        Args: { p_stock_demand: Json }
        Returns: undefined
      }
      approve_expense_atomic: { Args: { p_expense_id: string }; Returns: Json }
      assert_accounting_period_open: {
        Args: { p_date: string }
        Returns: undefined
      }
      assert_expense_date_postable: {
        Args: { p_date: string }
        Returns: undefined
      }
      assert_payment_not_before_document: {
        Args: { p_document_date: string; p_payment_date: string }
        Returns: undefined
      }
      assistant_briefing_seen: { Args: { p_id: string }; Returns: boolean }
      assistant_memory_delete: { Args: { p_id: string }; Returns: undefined }
      assistant_memory_for_turn: {
        Args: { p_limit?: number; p_record_id?: string; p_record_type?: string }
        Returns: {
          body: string
          id: string
          kind: string
          scope: string
          subject: string
        }[]
      }
      assistant_memory_forbidden: { Args: { p_text: string }; Returns: boolean }
      assistant_memory_recall: {
        Args: { p_limit?: number; p_query: string }
        Returns: {
          body: string
          id: string
          kind: string
          scope: string
          subject: string
          subject_id: string
          updated_at: string
        }[]
      }
      assistant_memory_save: {
        Args: {
          p_body: string
          p_confidence?: number
          p_evidence?: Json
          p_expires_at?: string
          p_kind?: string
          p_scope: string
          p_source?: string
          p_subject: string
          p_subject_id?: string
        }
        Returns: string
      }
      assistant_memory_touch: { Args: { p_ids: string[] }; Returns: undefined }
      assistant_memory_update: {
        Args: {
          p_body: string
          p_id: string
          p_kind?: string
          p_subject: string
        }
        Returns: undefined
      }
      assistant_month_cost: { Args: never; Returns: number }
      assistant_my_document_findings: {
        Args: { p_entity_id: string; p_entity_type: string }
        Returns: {
          doc_no: string
          first_seen_at: string
          rule_code: string
          severity: string
        }[]
      }
      assistant_proposal_claim: {
        Args: { p_hash: string; p_id: string; p_second_confirm?: boolean }
        Returns: Json
      }
      assistant_proposal_finish: {
        Args: { p_error?: string; p_id: string; p_ok: boolean; p_result?: Json }
        Returns: undefined
      }
      assistant_proposal_reject: { Args: { p_id: string }; Returns: undefined }
      assistant_watch_context: {
        Args: {
          p_doc_type: string
          p_partner_id?: string
          p_product_ids?: string[]
        }
        Returns: Json
      }
      audit_attach_trigger: {
        Args: {
          p_events: string
          p_module: string
          p_name: string
          p_table: string
          p_when?: string
        }
        Returns: undefined
      }
      audit_json_changed_keys: {
        Args: { p_new: Json; p_old: Json }
        Returns: Json[]
      }
      audit_log_read_event: {
        Args: { p_meta?: Json; p_module: string; p_table?: string }
        Returns: string
      }
      audit_request_ip: { Args: never; Returns: unknown }
      audit_request_user_id: { Args: never; Returns: string }
      audit_sanitize_row: { Args: { p_row: Json }; Returns: Json }
      audit_when_columns_changed: {
        Args: { p_columns: string[]; p_table: string }
        Returns: string
      }
      az_payroll_statutory: {
        Args: { p_gross: number; p_year?: number }
        Returns: {
          dsmf_employee: number
          dsmf_employer: number
          income_tax: number
          its_employee: number
          its_employer: number
          taxable_income: number
        }[]
      }
      base_quantity: {
        Args: { si: Database["public"]["Tables"]["sale_items"]["Row"] }
        Returns: number
      }
      budget_access: { Args: never; Returns: Json }
      budget_approve_request: {
        Args: { p_request: string }
        Returns: undefined
      }
      budget_control_list: {
        Args: never
        Returns: {
          coa_id: string
          code: string
          mode: string
          name: string
          period: string
          section: string
          updated_at: string
        }[]
      }
      budget_cut_request: {
        Args: { p_lines: Json; p_reason?: string; p_request: string }
        Returns: undefined
      }
      budget_cycle_requests: {
        Args: { p_cycle: string }
        Returns: {
          can_edit: boolean
          decided_at: string
          department_id: string
          department_name: string
          expense_total: number
          head_name: string
          last_year_expense: number
          last_year_revenue: number
          request_id: string
          return_reason: string
          revenue_targets: boolean
          revenue_total: number
          status: string
          submitted_at: string
        }[]
      }
      budget_cycles_list: {
        Args: never
        Returns: {
          approved: number
          created_at: string
          fiscal_year: number
          id: string
          name: string
          note: string
          request_deadline: string
          requests: number
          returned: number
          status: string
          submitted: number
          version_no: number
        }[]
      }
      budget_open_cycle: {
        Args: {
          p_deadline?: string
          p_name?: string
          p_note?: string
          p_year: number
        }
        Returns: string
      }
      budget_request_detail: { Args: { p_request: string }; Returns: Json }
      budget_return_request: {
        Args: { p_reason: string; p_request: string }
        Returns: undefined
      }
      budget_save_request: {
        Args: { p_lines: Json; p_request: string }
        Returns: undefined
      }
      budget_set_control: {
        Args: { p_coa: string; p_mode: string; p_period: string }
        Returns: undefined
      }
      budget_set_cycle_status: {
        Args: { p_cycle: string; p_status: string }
        Returns: undefined
      }
      budget_set_request_revenue: {
        Args: { p_on: boolean; p_request: string }
        Returns: undefined
      }
      budget_submit_request: { Args: { p_request: string }; Returns: undefined }
      budget_update_cycle: {
        Args: {
          p_cycle: string
          p_deadline: string
          p_name: string
          p_note?: string
        }
        Returns: undefined
      }
      build_and_validate_sale_stock_demand: {
        Args: { p_items: Json }
        Returns: Json
      }
      calculate_monthly_payroll_drafts: {
        Args: { p_month: number; p_year: number }
        Returns: number
      }
      calendar_busy: {
        Args: { p_from: string; p_to: string }
        Returns: {
          all_day: boolean
          end_at: string
          recurrence: string
          start_at: string
          user_id: string
        }[]
      }
      calendar_can_see: { Args: { p_event: string }; Returns: boolean }
      calendar_is_organizer: { Args: { p_event: string }; Returns: boolean }
      can_delegate_invoice_issuer: { Args: never; Returns: boolean }
      can_view_financials: { Args: never; Returns: boolean }
      cancel_cash_transfer: {
        Args: { p_reason: string; p_transfer_id: string }
        Returns: Json
      }
      cancel_expense_atomic: {
        Args: { p_expense_id: string; p_reason?: string }
        Returns: Json
      }
      cancel_import_shipment: {
        Args: { p_id: string; p_idempotency_key?: string; p_reason: string }
        Returns: Json
      }
      cancel_owner_transaction: {
        Args: { p_id: string; p_reason: string }
        Returns: Json
      }
      cancel_purchase_invoice_atomic: {
        Args: { p_purchase_id: string; p_reason?: string }
        Returns: Json
      }
      cancel_revaluation: {
        Args: { p_id: string; p_reason: string }
        Returns: Json
      }
      cancel_sales_invoice_atomic: {
        Args: { p_reason?: string; p_sale_id: string }
        Returns: Json
      }
      cancel_stock_transfer: {
        Args: { p_reason: string; p_transfer_id: string; p_user?: string }
        Returns: Json
      }
      cc_assign_documents: {
        Args: {
          p_department?: string
          p_docs: Json
          p_overwrite?: boolean
          p_project?: string
          p_split_rule?: string
        }
        Returns: Json
      }
      cc_assign_preview: {
        Args: {
          p_department?: string
          p_docs: Json
          p_overwrite?: boolean
          p_project?: string
          p_split_rule?: string
        }
        Returns: Json
      }
      cc_assign_undo: { Args: { p_batch: string }; Returns: Json }
      cc_backfill_expense_departments: { Args: never; Returns: number }
      cc_pl_by_dimension: {
        Args: {
          p_dimension?: string
          p_end: string
          p_project?: string
          p_start: string
          p_unit?: string
        }
        Returns: {
          amount: number
          coa_code: string
          coa_id: string
          coa_name: string
          dimension_id: string
          dimension_name: string
          section: string
        }[]
      }
      cc_pl_cell_lines: {
        Args: {
          p_coa?: string
          p_dimension: string
          p_dimension_id: string
          p_end: string
          p_limit?: number
          p_project?: string
          p_section?: string
          p_start: string
          p_unassigned: boolean
          p_unit?: string
        }
        Returns: {
          amount: number
          coa_code: string
          coa_name: string
          credit: number
          debit: number
          department_name: string
          description: string
          document_id: string
          document_type: string
          entry_date: string
          entry_id: string
          entry_no: string
          line_id: string
          line_memo: string
          project_name: string
        }[]
      }
      cc_resolve_department: {
        Args: { p_employee: string; p_explicit: string; p_warehouse: string }
        Returns: string
      }
      cc_save_settings: { Args: { p_required: Json }; Returns: Json }
      cc_save_split_rule: {
        Args: {
          p_id: string
          p_is_active: boolean
          p_lines: Json
          p_name: string
        }
        Returns: string
      }
      cc_set_document_dims: {
        Args: {
          p_department: string
          p_id: string
          p_kind: string
          p_project: string
        }
        Returns: undefined
      }
      cc_set_warehouse_department: {
        Args: { p_department: string; p_warehouse: string }
        Returns: undefined
      }
      cc_unassigned_documents: {
        Args: {
          p_coa?: string
          p_end: string
          p_kind?: string
          p_limit?: number
          p_partner?: string
          p_start: string
          p_warehouse?: string
        }
        Returns: {
          closed_period: boolean
          cost: number
          doc_date: string
          doc_no: string
          document_id: string
          employee_name: string
          head_department_id: string
          head_project_id: string
          kind: string
          line_count: number
          partner_name: string
          revenue: number
          suggested_department_id: string
          suggested_split_rule_id: string
          suggestion_source: string
          warehouse_name: string
        }[]
      }
      chatter_follow: {
        Args: { p_model: string; p_record: string; p_user: string }
        Returns: undefined
      }
      chatter_models: { Args: never; Returns: string[] }
      chatter_path_visible: { Args: { p_path: string }; Returns: boolean }
      chatter_record_visible: {
        Args: { p_model: string; p_record: string }
        Returns: boolean
      }
      chatter_upload_allowed: { Args: { p_path: string }; Returns: boolean }
      chatter_users: {
        Args: never
        Returns: {
          full_name: string
          id: string
        }[]
      }
      check_customer_ar_discrepancies: { Args: never; Returns: Json }
      check_partner_ledger_integrity: {
        Args: never
        Returns: {
          delta_gl: number
          delta_stored: number
          gl_balance: number
          ledger_balance: number
          partner_id: string
          partner_name: string
          stored_balance: number
        }[]
      }
      check_payment_permissions: {
        Args: { p_type: string; p_user_id: string }
        Returns: boolean
      }
      clear_import_shipment: {
        Args: { p_date?: string; p_id: string; p_idempotency_key?: string }
        Returns: Json
      }
      close_import_shipment: {
        Args: { p_id: string; p_idempotency_key?: string }
        Returns: Json
      }
      coa_add_subaccount: {
        Args: { p_names: Json; p_parent: string }
        Returns: Json
      }
      coa_credit_for_cash_in: { Args: { p_category: string }; Returns: string }
      coa_debit_for_cash_out: { Args: { p_category: string }; Returns: string }
      coa_group_code: { Args: { p_code: string }; Returns: string }
      coa_national_active: { Args: never; Returns: boolean }
      coa_remap_account: {
        Args: { p_from: string; p_reason: string; p_to: string }
        Returns: Json
      }
      coa_rename_subaccount: {
        Args: { p_id: string; p_names: Json }
        Returns: Json
      }
      coa_section: { Args: { p_code: string }; Returns: string }
      coa_set_role_account: {
        Args: { p_coa_id: string; p_reason: string; p_role: string }
        Returns: Json
      }
      coa_set_subaccount_active: {
        Args: { p_active: boolean; p_id: string }
        Returns: Json
      }
      coa_settings_chart: {
        Args: { p_as_of?: string }
        Returns: {
          account_type: string
          cash_accounts: string[]
          code: string
          credit: number
          debit: number
          id: string
          is_active: boolean
          is_group: boolean
          is_system: boolean
          legacy_code: string
          line_count: number
          name: string
          name_i18n: Json
          normal_side: string
          parent_id: string
          roles: string[]
          statement: string
        }[]
      }
      coa_statement_class: {
        Args: { p_account_type: string; p_code: string }
        Returns: string
      }
      compute_customer_open_ar: {
        Args: { p_customer_id: string }
        Returns: number
      }
      compute_partner_net_balance: {
        Args: { p_partner_id: string }
        Returns: number
      }
      compute_partner_open_payables: {
        Args: { p_partner_id: string }
        Returns: number
      }
      compute_partner_open_receivables: {
        Args: { p_partner_id: string }
        Returns: number
      }
      compute_production_issued_material_cost: {
        Args: { p_order_id: string }
        Returns: number
      }
      compute_production_wip_cost: {
        Args: { p_order_id: string }
        Returns: number
      }
      compute_supplier_open_ap: {
        Args: { p_supplier_id: string }
        Returns: number
      }
      confirm_import_shipment: {
        Args: { p_date?: string; p_id: string; p_idempotency_key?: string }
        Returns: Json
      }
      consignment_adjust_warehouse_stock: {
        Args: { p_delta: number; p_product_id: string; p_warehouse_id: string }
        Returns: undefined
      }
      create_account_atomic: {
        Args: {
          p_code: string
          p_name: string
          p_opening_balance?: number
          p_type: string
        }
        Returns: string
      }
      create_account_currency:
        | {
            Args: {
              p_code: string
              p_currency: string
              p_name: string
              p_type: string
            }
            Returns: string
          }
        | {
            Args: {
              p_code: string
              p_currency: string
              p_name: string
              p_opening: number
              p_rate: number
              p_type: string
            }
            Returns: string
          }
      create_consignment_dispatch_atomic: {
        Args: { p_payload: Json }
        Returns: Json
      }
      create_consignment_return_atomic: {
        Args: { p_payload: Json }
        Returns: Json
      }
      create_inventory_batch: {
        Args: {
          p_document_id: string
          p_document_type: string
          p_product_id: string
          p_quantity: number
          p_unit_cost: number
        }
        Returns: string
      }
      create_journal_entry: { Args: { p_payload: Json }; Returns: string }
      create_manual_expense_transaction: {
        Args: {
          p_account_id: string
          p_amount: number
          p_category: string
          p_created_by?: string
          p_description?: string
          p_notes?: string
        }
        Returns: string
      }
      create_partner_payment: { Args: { p_payload: Json }; Returns: Json }
      create_product_with_bom_atomic: {
        Args: { p_bom_rows?: Json; p_is_composite?: boolean; p_product: Json }
        Returns: Json
      }
      create_production_expense_atomic: {
        Args: {
          p_account_id: string
          p_account_name?: string
          p_actor_name?: string
          p_amount: number
          p_category: string
          p_code: string
          p_description: string
          p_expense_date: string
          p_notes?: string
          p_production_order_id: string
        }
        Returns: string
      }
      create_production_warehouse_slip: {
        Args: {
          p_items: Json
          p_notes?: string
          p_order_id: string
          p_slip_type: string
          p_warehouse_id: string
          p_warehouse_name: string
        }
        Returns: string
      }
      create_safety_stock_request: {
        Args: { p_product_id: string }
        Returns: string
      }
      crm_default_team: { Args: never; Returns: string }
      crm_first_stage: { Args: { p_team: string }; Returns: string }
      crm_outcome_stage: {
        Args: { p_team: string; p_won: boolean }
        Returns: string
      }
      crm_stage_for_code: {
        Args: { p_code: string; p_team: string }
        Returns: string
      }
      current_user_department: { Args: never; Returns: string }
      current_user_permissions: { Args: never; Returns: Json }
      current_user_role_name: { Args: never; Returns: string }
      current_user_scopes: { Args: never; Returns: Json }
      delete_import_draft: { Args: { p_id: string }; Returns: Json }
      document_folder_allowed: {
        Args: { p_folder: string; p_write: boolean }
        Returns: boolean
      }
      document_path_writable: { Args: { p_path: string }; Returns: boolean }
      document_rules_folder: { Args: { p_folder: string }; Returns: string }
      document_timestamp: { Args: never; Returns: string }
      document_today: { Args: never; Returns: string }
      duplicate_digits: { Args: { p_text: string }; Returns: string }
      duplicate_name_key: { Args: { p_name: string }; Returns: string }
      duplicate_name_similarity: {
        Args: { p_a: string; p_b: string }
        Returns: number
      }
      duplicate_party_name: { Args: { p_name: string }; Returns: string }
      duplicate_phone_key: { Args: { p_phone: string }; Returns: string }
      effective_user_permissions: { Args: never; Returns: Json }
      employee_is_payable: { Args: { p_status: string }; Returns: boolean }
      expense_cash_out: {
        Args: {
          p_account_id: string
          p_amount: number
          p_date: string
          p_expense_id: string
          p_fc?: number
          p_memo: string
          p_rate?: number
        }
        Returns: string
      }
      expense_coa_id: { Args: { p_expense_id: string }; Returns: string }
      expense_memo: { Args: { p_expense_id: string }; Returns: string }
      fifo_deplete_product: {
        Args: {
          p_product_id: string
          p_quantity: number
          p_sale_id: string
          p_sale_item_id: string
        }
        Returns: number
      }
      fifo_deplete_sale_item: {
        Args: {
          p_product_id: string
          p_quantity: number
          p_sale_id: string
          p_sale_item_id: string
        }
        Returns: number
      }
      finalize_import_cost: {
        Args: {
          p_actual: Json
          p_cost_line_id: string
          p_date?: string
          p_idempotency_key?: string
        }
        Returns: Json
      }
      find_duplicate_candidates: {
        Args: {
          p_entity: string
          p_exclude_id?: string
          p_limit?: number
          p_name: string
          p_phone?: string
          p_voen?: string
        }
        Returns: {
          amount: number
          code: string
          detail: string
          id: string
          match: string
          name: string
          score: number
        }[]
      }
      find_erp_event_by_idempotency: { Args: { p_key: string }; Returns: Json }
      founder_balances: {
        Args: never
        Returns: {
          capital_registered: number
          capital_unpaid: number
          company_owes: number
          dividends_payable: number
          drawings: number
          founder_owes: number
          goods_receivable: number
          last_date: string
          loan_payable: number
          loan_receivable: number
          net: number
          owner_id: string
          owner_name: string
        }[]
      }
      get_batch_available_stock: {
        Args: { p_product_id: string }
        Returns: number
      }
      get_composite_available_stock: {
        Args: { p_product_id: string }
        Returns: number
      }
      get_debtor_creditor_report: {
        Args: {
          p_as_of?: string
          p_dir?: string
          p_filters?: Json
          p_limit?: number
          p_offset?: number
          p_sort?: string
          p_tab?: string
        }
        Returns: Json
      }
      get_gl_balance_sheet: { Args: { p_as_of_date: string }; Returns: Json }
      get_gl_general_ledger: {
        Args: {
          p_account_id?: string
          p_end_date: string
          p_limit?: number
          p_offset?: number
          p_partner_id?: string
          p_start_date: string
        }
        Returns: Json
      }
      get_gl_pl_summary: {
        Args: { p_end_date: string; p_start_date: string }
        Returns: Json
      }
      get_gl_trial_balance: {
        Args: { p_end_date: string; p_start_date: string }
        Returns: Json
      }
      get_inventory_turnover_report: {
        Args: {
          p_category_id?: string
          p_end_date: string
          p_start_date: string
        }
        Returns: Json
      }
      get_partner_balances: {
        Args: { p_as_of?: string }
        Returns: {
          is_customer: boolean
          is_deleted: boolean
          is_supplier: boolean
          last_payment_amount: number
          last_payment_date: string
          net: number
          partner_id: string
          partner_name: string
          payable: number
          payment_terms_days: number
          receivable: number
        }[]
      }
      get_partner_reconciliation_act: {
        Args: { p_end_date: string; p_partner_id: string; p_start_date: string }
        Returns: Json
      }
      get_partner_statement: {
        Args: {
          p_from: string
          p_partner_id: string
          p_side?: string
          p_to: string
        }
        Returns: Json
      }
      get_partner_turnover: {
        Args: {
          p_dir?: string
          p_filters?: Json
          p_from: string
          p_limit?: number
          p_offset?: number
          p_sort?: string
          p_to: string
        }
        Returns: Json
      }
      get_product_available_stock: {
        Args: { p_product_id: string }
        Returns: number
      }
      get_warehouse_active_categories: {
        Args: { p_warehouse_id: string }
        Returns: {
          category_name: string
          product_count: number
          subcategory_name: string
        }[]
      }
      gl_account_code_for_role: { Args: { p_role: string }; Returns: string }
      gl_account_for_role: { Args: { p_role: string }; Returns: string }
      gl_coa_for_cash_account: {
        Args: { p_account_id: string; p_payment_method: string }
        Returns: string
      }
      gl_coa_for_payment_method: {
        Args: { p_payment_method: string }
        Returns: string
      }
      global_search: {
        Args: { p_limit?: number; p_query: string }
        Returns: Json
      }
      guard_ai_month_cost: { Args: never; Returns: number }
      guard_apply_schedule: { Args: never; Returns: boolean }
      guard_bulk_set_status: {
        Args: { p_ids: string[]; p_note?: string; p_status: string }
        Returns: number
      }
      guard_check_a1: {
        Args: { p_params: Json; p_since: string }
        Returns: {
          amount: number
          details: Json
          doc_date: string
          doc_no: string
          entity_id: string
          entity_type: string
          fingerprint: string
          partner_id: string
          partner_type: string
          severity: string
        }[]
      }
      guard_check_a10: {
        Args: { p_params: Json; p_since: string }
        Returns: {
          amount: number
          details: Json
          doc_date: string
          doc_no: string
          entity_id: string
          entity_type: string
          fingerprint: string
          partner_id: string
          partner_type: string
          severity: string
        }[]
      }
      guard_check_a2: {
        Args: { p_params: Json; p_since: string }
        Returns: {
          amount: number
          details: Json
          doc_date: string
          doc_no: string
          entity_id: string
          entity_type: string
          fingerprint: string
          partner_id: string
          partner_type: string
          severity: string
        }[]
      }
      guard_check_a3: {
        Args: { p_params: Json; p_since: string }
        Returns: {
          amount: number
          details: Json
          doc_date: string
          doc_no: string
          entity_id: string
          entity_type: string
          fingerprint: string
          partner_id: string
          partner_type: string
          severity: string
        }[]
      }
      guard_check_a4: {
        Args: { p_params: Json; p_since: string }
        Returns: {
          amount: number
          details: Json
          doc_date: string
          doc_no: string
          entity_id: string
          entity_type: string
          fingerprint: string
          partner_id: string
          partner_type: string
          severity: string
        }[]
      }
      guard_check_a5: {
        Args: { p_params: Json; p_since: string }
        Returns: {
          amount: number
          details: Json
          doc_date: string
          doc_no: string
          entity_id: string
          entity_type: string
          fingerprint: string
          partner_id: string
          partner_type: string
          severity: string
        }[]
      }
      guard_check_a6: {
        Args: { p_params: Json; p_since: string }
        Returns: {
          amount: number
          details: Json
          doc_date: string
          doc_no: string
          entity_id: string
          entity_type: string
          fingerprint: string
          partner_id: string
          partner_type: string
          severity: string
        }[]
      }
      guard_check_a7: {
        Args: { p_params: Json; p_since: string }
        Returns: {
          amount: number
          details: Json
          doc_date: string
          doc_no: string
          entity_id: string
          entity_type: string
          fingerprint: string
          partner_id: string
          partner_type: string
          severity: string
        }[]
      }
      guard_check_a8: {
        Args: { p_params: Json; p_since: string }
        Returns: {
          amount: number
          details: Json
          doc_date: string
          doc_no: string
          entity_id: string
          entity_type: string
          fingerprint: string
          partner_id: string
          partner_type: string
          severity: string
        }[]
      }
      guard_check_a9: {
        Args: { p_params: Json; p_since: string }
        Returns: {
          amount: number
          details: Json
          doc_date: string
          doc_no: string
          entity_id: string
          entity_type: string
          fingerprint: string
          partner_id: string
          partner_type: string
          severity: string
        }[]
      }
      guard_check_b1: {
        Args: { p_params: Json; p_since: string }
        Returns: {
          amount: number
          details: Json
          doc_date: string
          doc_no: string
          entity_id: string
          entity_type: string
          fingerprint: string
          partner_id: string
          partner_type: string
          severity: string
        }[]
      }
      guard_check_b2: {
        Args: { p_params: Json; p_since: string }
        Returns: {
          amount: number
          details: Json
          doc_date: string
          doc_no: string
          entity_id: string
          entity_type: string
          fingerprint: string
          partner_id: string
          partner_type: string
          severity: string
        }[]
      }
      guard_check_b3: {
        Args: { p_params: Json; p_since: string }
        Returns: {
          amount: number
          details: Json
          doc_date: string
          doc_no: string
          entity_id: string
          entity_type: string
          fingerprint: string
          partner_id: string
          partner_type: string
          severity: string
        }[]
      }
      guard_check_b4: {
        Args: { p_params: Json; p_since: string }
        Returns: {
          amount: number
          details: Json
          doc_date: string
          doc_no: string
          entity_id: string
          entity_type: string
          fingerprint: string
          partner_id: string
          partner_type: string
          severity: string
        }[]
      }
      guard_check_b5: {
        Args: { p_params: Json; p_since: string }
        Returns: {
          amount: number
          details: Json
          doc_date: string
          doc_no: string
          entity_id: string
          entity_type: string
          fingerprint: string
          partner_id: string
          partner_type: string
          severity: string
        }[]
      }
      guard_check_b6: {
        Args: { p_params: Json; p_since: string }
        Returns: {
          amount: number
          details: Json
          doc_date: string
          doc_no: string
          entity_id: string
          entity_type: string
          fingerprint: string
          partner_id: string
          partner_type: string
          severity: string
        }[]
      }
      guard_check_b7: {
        Args: { p_params: Json; p_since: string }
        Returns: {
          amount: number
          details: Json
          doc_date: string
          doc_no: string
          entity_id: string
          entity_type: string
          fingerprint: string
          partner_id: string
          partner_type: string
          severity: string
        }[]
      }
      guard_check_b8: {
        Args: { p_params: Json; p_since: string }
        Returns: {
          amount: number
          details: Json
          doc_date: string
          doc_no: string
          entity_id: string
          entity_type: string
          fingerprint: string
          partner_id: string
          partner_type: string
          severity: string
        }[]
      }
      guard_check_b9: {
        Args: { p_params: Json; p_since: string }
        Returns: {
          amount: number
          details: Json
          doc_date: string
          doc_no: string
          entity_id: string
          entity_type: string
          fingerprint: string
          partner_id: string
          partner_type: string
          severity: string
        }[]
      }
      guard_check_c1: {
        Args: { p_params: Json; p_since: string }
        Returns: {
          amount: number
          details: Json
          doc_date: string
          doc_no: string
          entity_id: string
          entity_type: string
          fingerprint: string
          partner_id: string
          partner_type: string
          severity: string
        }[]
      }
      guard_check_c2: {
        Args: { p_params: Json; p_since: string }
        Returns: {
          amount: number
          details: Json
          doc_date: string
          doc_no: string
          entity_id: string
          entity_type: string
          fingerprint: string
          partner_id: string
          partner_type: string
          severity: string
        }[]
      }
      guard_check_d1: {
        Args: { p_params: Json; p_since: string }
        Returns: {
          amount: number
          details: Json
          doc_date: string
          doc_no: string
          entity_id: string
          entity_type: string
          fingerprint: string
          partner_id: string
          partner_type: string
          severity: string
        }[]
      }
      guard_check_d2: {
        Args: { p_params: Json; p_since: string }
        Returns: {
          amount: number
          details: Json
          doc_date: string
          doc_no: string
          entity_id: string
          entity_type: string
          fingerprint: string
          partner_id: string
          partner_type: string
          severity: string
        }[]
      }
      guard_check_d3: {
        Args: { p_params: Json; p_since: string }
        Returns: {
          amount: number
          details: Json
          doc_date: string
          doc_no: string
          entity_id: string
          entity_type: string
          fingerprint: string
          partner_id: string
          partner_type: string
          severity: string
        }[]
      }
      guard_check_e1: {
        Args: { p_params: Json; p_since: string }
        Returns: {
          amount: number
          details: Json
          doc_date: string
          doc_no: string
          entity_id: string
          entity_type: string
          fingerprint: string
          partner_id: string
          partner_type: string
          severity: string
        }[]
      }
      guard_check_e2: {
        Args: { p_params: Json; p_since: string }
        Returns: {
          amount: number
          details: Json
          doc_date: string
          doc_no: string
          entity_id: string
          entity_type: string
          fingerprint: string
          partner_id: string
          partner_type: string
          severity: string
        }[]
      }
      guard_check_e3: {
        Args: { p_params: Json; p_since: string }
        Returns: {
          amount: number
          details: Json
          doc_date: string
          doc_no: string
          entity_id: string
          entity_type: string
          fingerprint: string
          partner_id: string
          partner_type: string
          severity: string
        }[]
      }
      guard_check_e4: {
        Args: { p_params: Json; p_since: string }
        Returns: {
          amount: number
          details: Json
          doc_date: string
          doc_no: string
          entity_id: string
          entity_type: string
          fingerprint: string
          partner_id: string
          partner_type: string
          severity: string
        }[]
      }
      guard_check_e5: {
        Args: { p_params: Json; p_since: string }
        Returns: {
          amount: number
          details: Json
          doc_date: string
          doc_no: string
          entity_id: string
          entity_type: string
          fingerprint: string
          partner_id: string
          partner_type: string
          severity: string
        }[]
      }
      guard_check_f1: {
        Args: { p_params: Json; p_since: string }
        Returns: {
          amount: number
          details: Json
          doc_date: string
          doc_no: string
          entity_id: string
          entity_type: string
          fingerprint: string
          partner_id: string
          partner_type: string
          severity: string
        }[]
      }
      guard_check_f2: {
        Args: { p_params: Json; p_since: string }
        Returns: {
          amount: number
          details: Json
          doc_date: string
          doc_no: string
          entity_id: string
          entity_type: string
          fingerprint: string
          partner_id: string
          partner_type: string
          severity: string
        }[]
      }
      guard_check_f3: {
        Args: { p_params: Json; p_since: string }
        Returns: {
          amount: number
          details: Json
          doc_date: string
          doc_no: string
          entity_id: string
          entity_type: string
          fingerprint: string
          partner_id: string
          partner_type: string
          severity: string
        }[]
      }
      guard_check_f4: {
        Args: { p_params: Json; p_since: string }
        Returns: {
          amount: number
          details: Json
          doc_date: string
          doc_no: string
          entity_id: string
          entity_type: string
          fingerprint: string
          partner_id: string
          partner_type: string
          severity: string
        }[]
      }
      guard_check_f5: {
        Args: { p_params: Json; p_since: string }
        Returns: {
          amount: number
          details: Json
          doc_date: string
          doc_no: string
          entity_id: string
          entity_type: string
          fingerprint: string
          partner_id: string
          partner_type: string
          severity: string
        }[]
      }
      guard_create_report: {
        Args: {
          p_body: string
          p_kind: string
          p_period_end?: string
          p_period_start?: string
          p_summary?: Json
          p_title: string
        }
        Returns: string
      }
      guard_dashboard: { Args: never; Returns: Json }
      guard_mark_seen: { Args: { p_what?: string }; Returns: undefined }
      guard_memory_delete: { Args: { p_id: string }; Returns: boolean }
      guard_memory_save: {
        Args: {
          p_body: string
          p_entity_id?: string
          p_entity_type?: string
          p_kind?: string
          p_source?: string
          p_source_ref?: string
          p_subject: string
        }
        Returns: string
      }
      guard_normalize_name: { Args: { p_name: string }; Returns: string }
      guard_notification_state: { Args: never; Returns: Json }
      guard_scan: {
        Args: { p_scope?: string[]; p_since?: string; p_trigger?: string }
        Returns: string
      }
      guard_schedule_state: { Args: never; Returns: Json }
      guard_scheduled_run: { Args: { p_mode: string }; Returns: string }
      guard_set_agent_suggestion: {
        Args: { p_id: string; p_suggestion: Json }
        Returns: boolean
      }
      guard_set_finding_status: {
        Args: { p_id: string; p_note?: string; p_status: string }
        Returns: Json
      }
      guard_set_schedule: {
        Args: {
          p_enabled: boolean
          p_incremental_minutes: number
          p_nightly_hour_utc: number
          p_retention_days: number
        }
        Returns: Json
      }
      guard_update_rule: {
        Args: {
          p_code: string
          p_enabled?: boolean
          p_params?: Json
          p_severity?: string
        }
        Returns: Json
      }
      has_permission: { Args: { perm: string }; Returns: boolean }
      home_account_balances: { Args: never; Returns: Json }
      home_crm_money: { Args: { p_month?: string }; Returns: Json }
      home_doc_counts: { Args: { p_status: string }; Returns: boolean }
      home_expenses_by_category: {
        Args: { p_from: string; p_to: string }
        Returns: Json
      }
      home_financial_series: {
        Args: { p_bucket?: string; p_from: string; p_to: string }
        Returns: Json
      }
      home_financial_summary: {
        Args: { p_from: string; p_to: string }
        Returns: Json
      }
      home_inventory_value: { Args: never; Returns: Json }
      home_payables_due: {
        Args: { p_days?: number; p_today?: string }
        Returns: Json
      }
      home_receivables: {
        Args: { p_today?: string; p_top?: number }
        Returns: Json
      }
      home_require_financials: { Args: never; Returns: undefined }
      home_sales_by_seller: {
        Args: { p_from: string; p_to: string }
        Returns: Json
      }
      home_top_revenue: {
        Args: { p_from: string; p_kind: string; p_limit?: number; p_to: string }
        Returns: Json
      }
      home_week_over_week: { Args: { p_today?: string }; Returns: Json }
      hr_leave_days_in_month: {
        Args: {
          p_end: string
          p_month: number
          p_start: string
          p_year: number
        }
        Returns: number
      }
      hr_unpaid_leave_deduction: {
        Args: {
          p_base_salary: number
          p_employee_id: string
          p_month: number
          p_year: number
        }
        Returns: number
      }
      import_shipment_has_postings: {
        Args: { p_shipment: string }
        Returns: boolean
      }
      import_shipment_is_draft: {
        Args: { p_shipment: string }
        Returns: boolean
      }
      import_shipment_is_open: {
        Args: { p_shipment: string }
        Returns: boolean
      }
      import_shipment_save_draft: {
        Args: {
          p_actor: string
          p_allocations: Json
          p_costs: Json
          p_header: Json
          p_id: string
          p_lines: Json
        }
        Returns: Json
      }
      import_shipment_transit_balance: {
        Args: { p_shipment_id: string }
        Returns: number
      }
      imports_can: { Args: { p_action: string }; Returns: boolean }
      imports_can_read: { Args: never; Returns: boolean }
      inventory_count_add_product: {
        Args: { p_count_id: string; p_product_id: string }
        Returns: Json
      }
      inventory_count_book_qty: {
        Args: { p_product_id: string; p_warehouse_id: string }
        Returns: number
      }
      inventory_count_book_qty_at: {
        Args: { p_as_of: string; p_product_id: string; p_warehouse_id: string }
        Returns: number
      }
      inventory_count_employee_options: {
        Args: never
        Returns: {
          department: string
          employee_code: string
          full_name: string
          id: string
          position: string
        }[]
      }
      inventory_count_expected_qty: {
        Args: { p_as_of: string; p_product_id: string; p_warehouse_id: string }
        Returns: number
      }
      inventory_count_post: {
        Args: { p_actor?: string; p_count_id: string }
        Returns: Json
      }
      inventory_count_refresh_totals: {
        Args: { p_count_id: string }
        Returns: undefined
      }
      inventory_count_reopen: {
        Args: { p_count_id: string }
        Returns: undefined
      }
      inventory_count_resync_book: {
        Args: { p_count_id: string }
        Returns: undefined
      }
      inventory_count_scan: {
        Args: { p_actor?: string; p_code: string; p_count_id: string }
        Returns: Json
      }
      inventory_count_set_responsibles: {
        Args: { p_actor?: string; p_count_id: string; p_employee_ids: string[] }
        Returns: string
      }
      inventory_count_start: { Args: { p_count_id: string }; Returns: Json }
      inventory_count_submit: { Args: { p_count_id: string }; Returns: Json }
      inventory_count_today: { Args: never; Returns: string }
      inventory_count_unit_cost: {
        Args: { p_product_id: string }
        Returns: number
      }
      inventory_count_unpost: {
        Args: { p_actor?: string; p_count_id: string; p_reason: string }
        Returns: Json
      }
      inventory_count_update_header: {
        Args: {
          p_actor?: string
          p_count_date: string
          p_count_id: string
          p_notes: string
          p_responsible: string
        }
        Returns: undefined
      }
      inventory_initial_balance_conflicts: {
        Args: { p_document_id: string }
        Returns: {
          current_stock: number
          line_no: number
          product_id: string
          product_name: string
          warehouse_id: string
        }[]
      }
      inventory_warehouse_product_ids: {
        Args: { p_warehouse_id: string }
        Returns: {
          product_id: string
        }[]
      }
      invoice_amend_in_progress: { Args: never; Returns: boolean }
      invoice_payment_date: {
        Args: { p_document_date: string; p_payment: Json }
        Returns: string
      }
      invoice_revision_suffix: { Args: { p_revision: number }; Returns: string }
      is_accounting_period_closed: {
        Args: { p_date: string }
        Returns: boolean
      }
      is_active_user: { Args: never; Returns: boolean }
      is_admin: { Args: never; Returns: boolean }
      is_invoice_cancelled: { Args: { p_status: string }; Returns: boolean }
      journal_entry_date: {
        Args: { je: Database["public"]["Tables"]["journal_entries"]["Row"] }
        Returns: string
      }
      log_erp_event: {
        Args: {
          p_event_type: string
          p_idempotency_key: string
          p_journal_entry_id: string
          p_payload: Json
          p_result: Json
          p_source_id: string
          p_source_table: string
        }
        Returns: string
      }
      log_import_event: {
        Args: {
          p_event_date?: string
          p_kind: string
          p_note?: string
          p_shipment_id: string
        }
        Returns: Json
      }
      lot_card_summary: { Args: { p_lot: string }; Returns: Json }
      lot_ctx_begin: { Args: { p: Json }; Returns: undefined }
      lot_ctx_end: { Args: never; Returns: undefined }
      lot_insert_inbound_pieces: {
        Args: { p_doc: Json; p_fields: Json; p_rows: Json }
        Returns: Json
      }
      lot_integrity_fix: {
        Args: { p_product: string; p_reason: string; p_warehouse: string }
        Returns: Json
      }
      lot_integrity_report: {
        Args: { p_days?: number }
        Returns: {
          actual: number
          check_code: string
          detail: string
          expected: number
          lot_id: string
          lot_no: string
          product_id: string
          product_name: string
          warehouse_id: string
          warehouse_name: string
        }[]
      }
      lot_movements_page: {
        Args: { p_limit?: number; p_lot: string; p_offset?: number }
        Returns: {
          counterparty_id: string
          counterparty_type: string
          created_by: string
          doc_id: string
          doc_line_id: string
          doc_no: string
          doc_type: string
          id: string
          kind: string
          movement_date: string
          pick_mode: string
          qty_delta: number
          recorded_at: string
          reverses_movement_id: string
          running_balance: number
          total_count: number
          warehouse_id: string
        }[]
      }
      lot_post_inbound_line: {
        Args: {
          p_doc: Json
          p_fields?: Json
          p_product: string
          p_qty: number
          p_warehouse: string
        }
        Returns: Json
      }
      lot_set_status: {
        Args: { p_lot_id: string; p_reason?: string; p_status: string }
        Returns: Json
      }
      lot_trace_forward: {
        Args: { p_lot: string }
        Returns: {
          counterparty_id: string
          counterparty_type: string
          doc_id: string
          doc_no: string
          doc_type: string
          first_date: string
          last_date: string
          qty: number
        }[]
      }
      lot_update: {
        Args: { p_fields: Json; p_lot_id: string; p_reason?: string }
        Returns: Json
      }
      lots_can: { Args: { p_action: string }; Returns: boolean }
      merge_parties: {
        Args: { p_apply?: boolean; p_source: string; p_target: string }
        Returns: {
          action: string
          column_name: string
          detail: string
          rows: number
          run_id: string
          step: string
          table_name: string
        }[]
      }
      merge_partners: {
        Args: { p_source_partner_id: string; p_target_partner_id: string }
        Returns: Json
      }
      merge_stock_demand: {
        Args: { p_demand: Json; p_product_id: string; p_quantity: number }
        Returns: Json
      }
      next_expense_doc_no: { Args: { p_date?: string }; Returns: string }
      next_import_shipment_no: { Args: { p_date?: string }; Returns: string }
      next_initial_balance_doc_no: {
        Args: { p_prefix?: string }
        Returns: string
      }
      next_inventory_count_doc_no: { Args: never; Returns: string }
      next_lot_no: { Args: { p_date?: string }; Returns: string }
      next_purchase_doc_no: { Args: { p_prefix?: string }; Returns: string }
      next_quotation_number: { Args: never; Returns: string }
      next_sales_doc_no: { Args: { p_prefix?: string }; Returns: string }
      org_apply_change: {
        Args: {
          p_actor?: string
          p_basis?: string
          p_effective_date: string
          p_payload?: Json
          p_type: string
        }
        Returns: Json
      }
      org_apply_due_changes: { Args: never; Returns: number }
      org_approver_for_employee: {
        Args: { p_at?: string; p_employee: string }
        Returns: string
      }
      org_is_unit_head: {
        Args: { p_at?: string; p_uid: string; p_unit: string }
        Returns: boolean
      }
      org_unit_head: {
        Args: { p_at?: string; p_department: string }
        Returns: string
      }
      org_user_employee: { Args: { p_uid?: string }; Returns: string }
      org_user_head_units: {
        Args: { p_at?: string; p_uid?: string }
        Returns: string[]
      }
      owner_fund_balances: {
        Args: never
        Returns: {
          capital: number
          drawings: number
          last_date: string
          loan_outstanding: number
          loans_in: number
          loans_repaid: number
          owner_id: string
          owner_name: string
        }[]
      }
      owner_transaction_codes: {
        Args: never
        Returns: {
          credit_codes: string
          debit_codes: string
          id: string
        }[]
      }
      party_add_role: {
        Args: { p_partner: string; p_role: string }
        Returns: string
      }
      party_balance_differences: {
        Args: { p_as_of?: string }
        Returns: {
          customer_id: string
          delta_payable: number
          delta_receivable: number
          ledger_payable: number
          ledger_receivable: number
          party_id: string
          party_name: string
          stored_payable: number
          stored_receivable: number
          supplier_id: string
        }[]
      }
      party_balances: {
        Args: { p_as_of?: string }
        Returns: {
          as_of: string
          customer_id: string
          net: number
          party_id: string
          payable: number
          receivable: number
          supplier_id: string
        }[]
      }
      party_currency_balances: {
        Args: { p_as_of?: string; p_party_id?: string }
        Returns: {
          currency_code: string
          party_id: string
          payable: number
          payable_fc: number
          receivable: number
          receivable_fc: number
        }[]
      }
      party_fill_documents: {
        Args: { p_apply?: boolean }
        Returns: {
          action: string
          column_name: string
          detail: string
          n: number
          run_id: string
          table_name: string
        }[]
      }
      party_fill_documents_undo: {
        Args: { p_apply?: boolean; p_run_id: string }
        Returns: {
          action: string
          column_name: string
          n: number
          table_name: string
        }[]
      }
      party_link_roles: {
        Args: { p_apply?: boolean }
        Returns: {
          action: string
          detail: string
          partner_id: string
          row_id: string
          run_id: string
          table_name: string
        }[]
      }
      party_link_roles_undo: {
        Args: { p_apply?: boolean; p_run_id: string }
        Returns: {
          action: string
          column_name: string
          detail: string
          row_id: string
          table_name: string
        }[]
      }
      party_lookup_others: {
        Args: { p_limit?: number; p_query: string; p_role: string }
        Returns: {
          code: string
          company_name: string
          name: string
          partner_id: string
          phone: string
          roles: string[]
          voen: string
        }[]
      }
      party_merge_runs: {
        Args: { p_limit?: number }
        Returns: {
          changes: number
          merged_at: string
          run_id: string
          source_id: string
          source_name: string
          target_id: string
          target_name: string
          undone: number
        }[]
      }
      party_sync_identity: {
        Args: { p_apply?: boolean }
        Returns: {
          action: string
          column_name: string
          detail: string
          new_value: Json
          old_value: Json
          partner_id: string
          run_id: string
        }[]
      }
      party_sync_identity_undo: {
        Args: { p_apply?: boolean; p_run_id: string }
        Returns: {
          action: string
          column_name: string
          detail: string
          partner_id: string
        }[]
      }
      party_unification_report: {
        Args: never
        Returns: {
          consignee_ids: string[]
          customer_id: string
          details: string
          documents: number
          entity_key: string
          group_key: string
          kind: string
          name: string
          partner_id: string
          payable: number
          phone: string
          receivable: number
          roles: string[]
          section: string
          supplier_id: string
          voen: string
        }[]
      }
      pay_employee_advance_atomic: {
        Args: {
          p_account_id: string
          p_amount: number
          p_created_by?: string
          p_description?: string
          p_employee_id: string
          p_request_date?: string
        }
        Returns: string
      }
      pay_import_cost_advance: {
        Args: {
          p_amount_fc: number
          p_cost_line_id: string
          p_idempotency_key?: string
          p_note: string
          p_payment_date: string
          p_rate: number
          p_splits: Json
        }
        Returns: Json
      }
      pay_import_payable: {
        Args: {
          p_amount_fc?: number
          p_idempotency_key?: string
          p_note: string
          p_payable_id: string
          p_payment_date: string
          p_rate?: number
          p_splits: Json
        }
        Returns: Json
      }
      pay_payroll_run_atomic: {
        Args: {
          p_account_id: string
          p_created_by?: string
          p_payroll_id: string
        }
        Returns: string
      }
      payroll_bands_amount: {
        Args: { p_bands: Json; p_gross: number }
        Returns: number
      }
      payroll_calc: { Args: { p_gross: number; p_rules: Json }; Returns: Json }
      payroll_rate_set_for: {
        Args: { p_country?: string; p_period: string; p_sector?: string }
        Returns: {
          country: string
          created_at: string
          created_by: string | null
          effective_from: string
          id: string
          name: string
          notes: string | null
          rules: Json
          sector: string
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "payroll_rate_sets"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      peek_next_initial_balance_doc_no: {
        Args: { p_prefix?: string }
        Returns: string
      }
      peek_next_purchase_doc_no: {
        Args: { p_prefix?: string }
        Returns: string
      }
      peek_next_sales_doc_no: { Args: { p_prefix?: string }; Returns: string }
      post_cash_transaction: {
        Args: {
          p_account_id: string
          p_amount: number
          p_category: string
          p_notes?: string
          p_production_order_id?: string
          p_source_id?: string
          p_source_type?: string
          p_type: string
        }
        Returns: string
      }
      post_cash_transfer: { Args: { p_payload: Json }; Returns: Json }
      post_cash_transfer_fc: { Args: { p_payload: Json }; Returns: Json }
      post_expense_atomic: { Args: { p_expense_id: string }; Returns: string }
      post_expense_internal: { Args: { p_expense_id: string }; Returns: string }
      post_initial_balance_journal: {
        Args: { p_document_id: string }
        Returns: string
      }
      post_inventory_writeoff: { Args: { p_payload: Json }; Returns: Json }
      post_journal_entry: { Args: { p_payload: Json }; Returns: string }
      post_owner_transaction: { Args: { p_payload: Json }; Returns: Json }
      post_partner_payment_gl_journal: {
        Args: {
          p_amount: number
          p_cash_account_id: string
          p_partner_id: string
          p_payment_id: string
          p_payment_method: string
          p_payment_type: string
          p_reference_note?: string
        }
        Returns: string
      }
      post_production_expense_cash: {
        Args: {
          p_account_id: string
          p_amount: number
          p_category: string
          p_notes: string
          p_production_order_id: string
          p_source_id?: string
        }
        Returns: string
      }
      post_purchase_bill_gl_journal: {
        Args: {
          p_idempotency?: string
          p_invoice_number: string
          p_purchase_id: string
          p_supplier_id: string
          p_total: number
        }
        Returns: string
      }
      post_purchase_invoice_draft: {
        Args: { p_purchase_id: string }
        Returns: Json
      }
      post_revaluation: {
        Args: { p_date: string; p_expected: number }
        Returns: Json
      }
      post_sale_cogs_journal: {
        Args: {
          p_doc_no: string
          p_idempotency?: string
          p_sale_id: string
          p_total_cogs: number
        }
        Returns: string
      }
      post_sale_invoice_gl_journal: {
        Args: {
          p_customer_id: string
          p_doc_no: string
          p_idempotency?: string
          p_sale_id: string
          p_total: number
        }
        Returns: string
      }
      post_sales_invoice_draft: { Args: { p_sale_id: string }; Returns: Json }
      post_stock_transfer: { Args: { p_payload: Json }; Returns: Json }
      prepay_import_supplier: {
        Args: {
          p_amount_fc: number
          p_idempotency_key?: string
          p_note: string
          p_payment_date: string
          p_rate: number
          p_shipment_id: string
          p_splits: Json
        }
        Returns: Json
      }
      preview_document_date_change: {
        Args: {
          p_document_id: string
          p_document_type: string
          p_new_date: string
          p_options?: Json
        }
        Returns: Json
      }
      process_invoice_payment_event: {
        Args: { p_payload: Json }
        Returns: Json
      }
      process_mixed_dimensional_sale: {
        Args: {
          p_amount?: number
          p_item_type: string
          p_piece_count?: number
          p_product_id: string
          p_sale_item_id?: string
          p_sale_mode?: string
          p_warehouse_id: string
        }
        Returns: Json
      }
      process_production_advance_payment_event: {
        Args: { p_payload: Json }
        Returns: Json
      }
      process_production_delivery_event: {
        Args: { p_account_id?: string; p_order_id: string }
        Returns: Json
      }
      process_production_material_issue_event: {
        Args: {
          p_material_ids?: string[]
          p_order_id: string
          p_update_status?: boolean
        }
        Returns: Json
      }
      process_production_ready_event: {
        Args: { p_order_id: string }
        Returns: Json
      }
      process_purchase_receipt_event: {
        Args: { p_payload: Json }
        Returns: Json
      }
      process_sale_fifo_cogs: {
        Args: { p_doc_no?: string; p_idempotency?: string; p_sale_id: string }
        Returns: Json
      }
      process_sales_invoice_event: { Args: { p_payload: Json }; Returns: Json }
      production_material_line_cost: {
        Args: { p_line_cost: number; p_quantity: number; p_unit_cost: number }
        Returns: number
      }
      production_record_furniture_receipt_from_order: {
        Args: { p_order_id: string }
        Returns: string
      }
      production_record_material_issue_slip: {
        Args: { p_material_ids?: string[]; p_order_id: string }
        Returns: string
      }
      profile_display_names: {
        Args: { p_ids: string[] }
        Returns: {
          full_name: string
          id: string
        }[]
      }
      purge_expired_audit_logs: { Args: never; Returns: number }
      rate_supplier_delivery: {
        Args: {
          p_notes?: string
          p_purchase_id: string
          p_quality: number
          p_speed: number
        }
        Returns: undefined
      }
      receive_import_shipment: {
        Args: {
          p_date?: string
          p_id: string
          p_idempotency_key?: string
          p_lines: Json
          p_note?: string
        }
        Returns: Json
      }
      reconcile_account_balance_atomic: {
        Args: { p_account_id?: string }
        Returns: Json
      }
      reconcile_accounts_for_transactions: {
        Args: { p_account_ids: string[] }
        Returns: undefined
      }
      reconcile_customer_ar_balances: {
        Args: { p_customer_id?: string }
        Returns: Json
      }
      record_expense_atomic: { Args: { p_payload: Json }; Returns: Json }
      refresh_customer_ar_balance: {
        Args: { p_customer_id: string }
        Returns: number
      }
      refresh_partner_linked_balances: {
        Args: { p_partner_id: string }
        Returns: undefined
      }
      refresh_supplier_ap_balance: {
        Args: { p_supplier_id: string }
        Returns: number
      }
      reimburse_expense_atomic: {
        Args: {
          p_account_id: string
          p_expense_id: string
          p_pay_date?: string
          p_rate?: number
        }
        Returns: string
      }
      reject_expense_atomic: {
        Args: { p_expense_id: string; p_reason?: string }
        Returns: undefined
      }
      reopen_import_shipment: { Args: { p_id: string }; Returns: Json }
      require_permission: { Args: { perm: string }; Returns: boolean }
      resolve_coa_id: { Args: { p_code: string }; Returns: string }
      resolve_date_change_document: {
        Args: { p_transaction_id: string }
        Returns: Json
      }
      resolve_default_cash_account_id: {
        Args: { p_payment_method: string }
        Returns: string
      }
      resolve_financial_category_id: {
        Args: { p_name: string; p_type?: string }
        Returns: string
      }
      resolve_gl_account_id: { Args: { p_code: string }; Returns: string }
      resolve_unified_partner_id: {
        Args: { p_customer_id?: string; p_supplier_id?: string }
        Returns: string
      }
      restore_sale_stock: { Args: { p_sale_id: string }; Returns: number }
      return_production_material_stock: {
        Args: { p_material_id: string }
        Returns: number
      }
      revaluation_preview: { Args: { p_date: string }; Returns: Json }
      revaluation_scheduled: { Args: { p_date: string }; Returns: Json }
      reverse_document_cash_transactions: {
        Args: {
          p_doc_label: string
          p_reason: string
          p_source_id: string
          p_source_type: string
        }
        Returns: number
      }
      reverse_document_journals: {
        Args: { p_document_id: string; p_reason?: string }
        Returns: number
      }
      reverse_journal_entry: {
        Args: { p_date?: string; p_entry_id: string; p_reason?: string }
        Returns: string
      }
      reverse_orphaned_document_journals: {
        Args: { p_reason?: string }
        Returns: number
      }
      rollback_mixed_dimensional_sale: {
        Args: { p_sale_item_id: string }
        Returns: Json
      }
      sales_doc_serial: { Args: { p_value: string }; Returns: number }
      save_count_progress: {
        Args: { p_actor?: string; p_count_id: string; p_lines: Json }
        Returns: Json
      }
      save_purchase_invoice_draft: { Args: { p_payload: Json }; Returns: Json }
      save_sales_invoice_draft: { Args: { p_payload: Json }; Returns: Json }
      search_key: { Args: { p_text: string }; Returns: string }
      set_account_opening_balance_atomic: {
        Args: { p_account_id: string; p_target_balance: number }
        Returns: Json
      }
      set_account_opening_balance_fc: {
        Args: { p_account_id: string; p_rate: number; p_target: number }
        Returns: Json
      }
      set_consignment_initial_balance_atomic: {
        Args: { p_payload: Json }
        Returns: Json
      }
      set_customer_opening_balance_atomic: {
        Args: { p_customer_id: string; p_opening_balance: number }
        Returns: number
      }
      set_supplier_opening_balance_atomic: {
        Args: { p_opening_balance: number; p_supplier_id: string }
        Returns: number
      }
      settle_consignment_partner_atomic: {
        Args: { p_payload: Json }
        Returns: Json
      }
      stock_available: {
        Args: { p_product_id: string; p_warehouse_id: string }
        Returns: number
      }
      stock_default_warehouse: { Args: never; Returns: string }
      stock_integrity_fix: {
        Args: { p_actor?: string; p_issue: string; p_product_ids?: string[] }
        Returns: Json
      }
      stock_integrity_report: {
        Args: never
        Returns: {
          details: string
          fixable: boolean
          issue: string
          product_code: string
          product_id: string
          product_name: string
          stock_after: number
          stock_before: number
        }[]
      }
      stock_move: {
        Args: {
          p_delta: number
          p_product_id: string
          p_strict?: boolean
          p_warehouse_id: string
        }
        Returns: number
      }
      stock_move_key: {
        Args: { p_delta: number; p_key: string; p_strict?: boolean }
        Returns: number
      }
      stock_shortage_message: {
        Args: {
          p_available: number
          p_product_id: string
          p_required: number
          p_warehouse_id: string
        }
        Returns: string
      }
      stock_sync_skip: { Args: { p_on: boolean }; Returns: undefined }
      stock_sync_use_warehouse: {
        Args: { p_warehouse_id: string }
        Returns: undefined
      }
      storage_upload_allowed: { Args: never; Returns: boolean }
      submit_expense_atomic: {
        Args: { p_expense_id: string }
        Returns: undefined
      }
      tenant_ai_used_usd: { Args: never; Returns: number }
      tenant_limit_status: { Args: never; Returns: Json }
      tenant_storage_used_bytes: { Args: never; Returns: number }
      todo_ensure_stages: { Args: { p_user?: string }; Returns: string }
      todo_is_member: { Args: { p_task: string }; Returns: boolean }
      unmerge_parties: {
        Args: { p_apply?: boolean; p_run_id: string }
        Returns: {
          action: string
          column_name: string
          detail: string
          row_id: string
          table_name: string
        }[]
      }
      unpost_inventory_initial_balance: {
        Args: { p_actor?: string; p_document_id: string; p_reason?: string }
        Returns: Json
      }
      update_import_tracking: {
        Args: { p_fields: Json; p_id: string }
        Returns: Json
      }
      update_inventory_writeoff: {
        Args: { p_id: string; p_payload: Json }
        Returns: Json
      }
      use_document_date: { Args: { p_date: string }; Returns: undefined }
      user_can_access_own_sales_row: {
        Args: { p_created_by: string; p_issued_by: string; p_seller_id: string }
        Returns: boolean
      }
      user_can_read_employee_row: {
        Args: { p_department: string }
        Returns: boolean
      }
      user_has_permission: { Args: { perm: string }; Returns: boolean }
      user_has_warehouse_access: {
        Args: { p_warehouse_id: string }
        Returns: boolean
      }
      user_is_admin: { Args: never; Returns: boolean }
      user_record_access_all: { Args: never; Returns: boolean }
      vat_gl_enabled: { Args: never; Returns: boolean }
      vat_gl_history_gap: {
        Args: never
        Returns: {
          doc_input_vat: number
          doc_output_vat: number
          gl_input_total: number
          gl_input_vat: number
          gl_output_total: number
          gl_output_vat: number
          input_gap: number
          month: string
          output_gap: number
        }[]
      }
      vat_month_summary: {
        Args: { p_from?: string; p_to?: string }
        Returns: {
          input_vat: number
          month: string
          offsets: number
          open_payable: number
          open_receivable: number
          output_vat: number
          paid_to_budget: number
        }[]
      }
      vat_settlement_cancel: {
        Args: { p_id: string; p_reason: string }
        Returns: Json
      }
      vat_settlement_post: { Args: { p_payload: Json }; Returns: Json }
      vat_settlement_preview: { Args: { p_month: string }; Returns: Json }
      vat_unified_enabled: { Args: never; Returns: boolean }
      vat_unified_settings: { Args: never; Returns: Json }
    }
    Enums: {
      slip_status: "pending" | "approved" | "rejected"
      slip_type: "inbound" | "outbound" | "waste"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      slip_status: ["pending", "approved", "rejected"],
      slip_type: ["inbound", "outbound", "waste"],
    },
  },
} as const

